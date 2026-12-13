# scx-gpu

The Dawn renderer (Direct3D 11 by default on Windows, D3D12 optional, Metal on macOS, through the C `webgpu.h`). Painting reads only the `Scene` it is given (D-23). Use it from one thread.

- `scx::gpu::Renderer::create(native_handle, size, GpuOptions = {})`: instance, adapter, device, surface and pipelines. Prefers a hardware adapter; on Windows it falls back to the WARP software adapter, on the backend in use (D3D11 by default, D3D12 when asked), and `SCX_GPU_ADAPTER=warp` forces WARP. On macOS the adapter is the Metal GPU and there is no software fallback: with no Metal device, `create` fails with "no GPU adapter: ...; this platform has no software GPU adapter", and `SCX_GPU_ADAPTER=warp` fails the same way. The prebuilt Dawn has only the Metal backend, so a software path would need Dawn's SwiftShader (Vulkan) backend, which the nightly does not include.
- `GpuOptions{backend, compiler}`: `Backend::kD3D12` or `kD3D11` (Windows; `kDefault` is D3D11, D-41; Dawn picks Metal on macOS) and `ShaderCompiler::kFxc` (default) or `kDxc`. A field left at its default reads `SCX_GPU_BACKEND=d3d11|d3d12` and `SCX_D3D_COMPILER=fxc|dxc`. An unknown backend name fails `create` with a message. D3D11 and D3D12 draw identical pixels here (E2E `rune-hello backends`).
- `Renderer::create_offscreen(GpuOptions = {})`: the same device, adapter selection and pipelines with no window or surface. `render(scene, true)` draws to an offscreen BGRA8Unorm texture of `Scene::viewport` size and reads it back; `resize` does nothing.
- `Renderer::adapter()`: description, backend and kind of the adapter in use.
- `Renderer::resize(size)`: reconfigures the surface. A zero size pauses rendering.
- `Renderer::upload_atlas(size, r8_pixels)`: copies the glyph atlas.
- `Renderer::render(scene, capture)`: draws, presents, and optionally returns the presented frame as a tightly packed RGBA8 `Image`.
- `Renderer::first_error()`: the first validation or device-lost message.
- `Scene`: clear color, `RectInstance`s (rect, radius, fill) and `GlyphInstance`s (rect, uv, color). `Scene::runs` is the draw order across both lists: empty means all rects then all glyphs (M1's order); otherwise the runs are drawn in order, so a rect painted after a text covers it. A run is drawn with one instanced draw whose first instance is the run's offset.

Rounded rectangles are one instanced draw with an SDF fragment shader (WGSL). Blending is done in sRGB-encoded space on an 8-bit UNORM target, so colors reach the screen unchanged.

## Per-platform files

| Windows | macOS | Role |
| --- | --- | --- |
| `surface_win.cc` | `surface_mac.mm` | Wraps the window handle in a Dawn surface: an HWND, or the `CAMetalLayer` of the window's `NSView` (`SurfaceSourceMetalLayer`). The `.mm` is Cocoa glue only and built with ARC. |
| `adapter_win.cc` | `adapter_mac.cc` | The software adapter hook: WARP by LUID, or none. |

On macOS the surface offers BGRA8Unorm, so the sRGB-encoded blending convention holds, and the capture path reads back the drawable (`CopySrc` makes Dawn clear `framebufferOnly`).

Dawn loads the HLSL compiler DLLs from the executable's directory only (not System32). The default is FXC, so only `d3dcompiler_47.dll` (4.7 MB) ships; Dawn's `use_dxc` toggle is disabled on the device to get that. `SCX_D3D_COMPILER=dxc` needs `dxcompiler.dll` and `dxil.dll` (15.8 MB) next to the exe: configure with `-DSCX_D3D_DXC=ON`. `scx_copy_d3d_runtime(target)` in `third_party/CMakeLists.txt` copies them from the Windows SDK after each build.

## Startup: how it is made fast, and how that can fail (D-41)

Written before the code, as the rule asks. Measured on the RTX 5070 Ti, a first frame costs about 5 ms before `main`, 18 ms for the window, 105 to 120 ms for the GPU driver to load (a bare `D3D11CreateDevice` takes that long in a 40-line program), 12 ms of shader and pipeline creation, and 10 ms to configure the surface and present. `SCX_TRACE_STARTUP=1` prints these as one JSON line (`bun run bench:startup`).

What the startup path does, in order of the size of the win:

1. **Choose the adapter by LUID.** `IDXGIFactory6::EnumAdapterByGpuPreference(HIGH_PERFORMANCE)` names the GPU without loading any driver, and Dawn then examines only that adapter instead of every GPU in the machine (the Radeon iGPU's driver stays unloaded).
2. **Set up the GPU on a worker thread** (`RendererStart`) while the main thread creates the window, loads the font and builds the tree. The surface is attached on the main thread after the join.
3. **Keep Dawn's compiled shaders on disk** (`shader_cache.cc`), under `%LOCALAPPDATA%\scx\cache\<key>\` (`~/Library/Caches/scx/<key>/` on macOS).
4. **Show the window after the first frame is presented**, so no blank client area is ever on screen. On Windows the window is created cloaked (`DWMWA_CLOAK`), so the ~14 ms `ShowWindow` runs while the GPU loads, and `show()` uncloaks it with DWM transitions disabled. Showing it plainly after the first frame costs a ~110 ms DWM fade-in; showing it before costs a ~130 ms white window (`--show early`, measured, rejected).

Switches for measuring each step: `SCX_GPU_STARTUP=sync` (no worker), `SCX_SHADER_CACHE=off`, `SCX_CACHE_DIR=<dir>`, `SCX_GPU_ENUMERATE=1` (Dawn enumerates, no LUID). Measured on D3D11, warm cache, 20 launches: trace total 196 ms before, 137 ms after (cold cache 150 ms); D3D12 281 ms before, 199 ms after (cold 215 ms). The remaining ~110 ms is the driver loading inside `D3D11CreateDevice`. Dawn's `skip_validation` toggle was tried and gave no change (136.7 vs 136.8 ms), so it is not used.

### Failure modes

| # | How it fails | What stops it, and the test |
| --- | --- | --- |
| 1 | **A stale shader cache after a Dawn or driver update.** Old compiled blobs are used with a new compiler or driver. | The cache directory name is a hash of the Dawn version (`DAWN_VERSION`), the backend, the shader compiler, the adapter's name, vendor and device ids, and the driver description string; Dawn's own key adds the shader text and its options. A new driver or Dawn gets a new directory, and an entry is only read from its own. At most four key directories are kept; the first store into a new one deletes the oldest. Not testable here without installing a driver: the key's inputs are printed in the trace (`cache_key` tag) and the E2E checks that a different compiler (`SCX_D3D_COMPILER`) and backend use different directories. |
| 2 | **A corrupt or partly written cache file.** A crash or full disk during a write, a flipped bit, a truncated file, a file from another program. | Writes go to a temporary file and are renamed over the entry, so a reader sees the old file or the whole new one. A file starts with a magic, the key and value sizes and a 64-bit checksum of the value; a load checks the magic, that the sizes fit the file, that the stored key equals the requested key, and the checksum. Any mismatch deletes the file and reports a miss, so Dawn compiles. E2E: write garbage, truncate and flip a byte in every entry of a warm cache, then snap; the run exits 0 and the PNG is byte-identical to the cold one. |
| 3 | **A cache directory that cannot be written** (read-only profile, full disk, `LOCALAPPDATA` unset, a file where the directory should be). | Creating the directory and every store ignore errors (the cache is an optimization, never a dependency); loads from an unreadable directory are misses. E2E: `SCX_CACHE_DIR` pointing below a regular file and at a read-only directory still render, exit 0, byte-identical PNG, no GPU error. |
| 4 | **A race between the GPU worker thread and the window.** The main thread uses a half-built device; the window closes or fails while the worker runs; two threads touch one object. | The worker only runs `create_device` and `create_pipelines` on data it owns (options by value, constant shader text). The `Renderer` is handed to the main thread only by `finish()`, which joins the worker first, so its writes happen-before every use. The surface is created in `finish()` on the main thread (a `CAMetalLayer` must be). `~RendererStart` joins, so an early return or an error never leaves a running thread, and a worker error is returned from `finish()`. Dawn's callbacks write the error log under a mutex. D-23 holds: painting still runs on one thread and reads only the engine's own tree, and the worker never sees a `Scene`, a `Document` or JS. `SCX_GPU_STARTUP=sync` runs the same code inline. E2E: 20 snaps and 20 windowed launches with the worker give the same pixels and exit 0; a failing backend name still reports its error from `finish()`. |
| 5 | **The first frame is shown before the atlas is uploaded**, so text is missing. | `FrameRenderer::draw` uploads the atlas whenever its version changed, before it renders; the first draw always uploads. The window is shown only after that frame's present. E2E: the first windowed frame (`--frames 1`, `--snap`) contains the label's pixels. |
| 6 | **A white (or black) flash.** The window is on screen before it has content. | The window is created hidden (cloaked on Windows) and shown after the first present (`Window::show()`), so the first thing visible is the finished frame. The bench flags a sample showing pure white or black in the label region (`flash`, README P4b); `--show early` produces about 10 per launch, the default none. The pixel sampler's sample count of "window visible but not the background colour" must be 0 (README P4). If showing first were faster the flash would still make it unacceptable. |
| 7 | **A WARP fallback that is slower**, or is chosen by mistake. | WARP is used only when no hardware adapter answers, or when `SCX_GPU_ADAPTER=warp`. The hardware path never tries WARP first. The startup trace prints the adapter kind, and E2E checks that a normal run on a machine with a GPU says `discrete` or `integrated`, not `software`. The cache is keyed by adapter, so WARP's shaders never mix with the GPU's. Measured WARP cost is in the report, not hidden. |
| 8 | **The LUID choice picks the wrong GPU** (a laptop's iGPU while a dGPU is on) or none. | It asks Windows for the high-performance GPU, as Dawn's `powerPreference` did; a software adapter or a failure falls back to Dawn's own enumeration. The adapter line printed at start shows the result. |
| 9 | **The worker's format guess is wrong.** Pipelines are built before the surface exists, with BGRA8Unorm. | `finish()` picks the surface format and, if it is not the one the pipelines use, rebuilds them on the main thread. D3D and Metal always offer BGRA8Unorm, so this does not run today. |

## Glyph pixels and atlas placement (D-50)

Written before the change. A glyph's pixels must not depend on where it sits in the atlas. Glyph quads are placed on whole pixels and drawn 1:1, and the atlas has a 1 px padding around every glyph. The glyph shader reads one texel per fragment with `textureLoad` at integer coordinates (no sampler), so no filter weights are involved.

| # | How it fails | What stops it, and the test |
| --- | --- | --- |
| 1 | **A glyph at a fractional position.** The nearest texel is taken at the pixel center, so a glyph moved by a fraction of a pixel would shift by a whole texel. | Paint rounds every glyph origin to a whole device pixel (`text_origin`, `shape_line`), so no quad is fractional. The E2E pictures compare glyphs at whole positions only. A fractional case is not covered by an E2E yet. |
| 2 | **A scale other than 1.** A glyph is rasterized at font size times scale, so its quad is 1:1 in device pixels at any scale. A quad drawn at another size would take the nearest texel, not a blend. | Quad size equals the texel size by construction. E2E: the decoy and fresh pictures are compared at 1, 1.5 and 2x (`text-cache.test.ts`). Scales 1.25 and 1.5 were also checked by hand (probe). |
| 3 | **The atlas texel size.** UVs are stored as `x / side`. The vertex shader rounds `uv * size` to recover `x`, where `size` is the uploaded texture's `textureDimensions`, so the side must match the texture. | The engine fixes the side when it loads and never changes it; the texture is made at that size. E2E: atlas sides 160, 256 and 1024 (probe), and the 86 px reset test. |
| 4 | **A reset or a full atlas.** Quads made before a reset point at texels that are gone. | Epoch and retry logic (D-46). E2E: `a glyph atlas that fills is emptied and the frame is made again`. |
| 5 | **Sampling into the padding.** A glyph's edge texel is next to padding. A filter at the edge mixes in the neighbour, and an exact read with a rounding error would step into it. | Each fragment reads the texel under its center, clamped to the atlas. The padding is never a fragment's own texel. |
| 6 | **D3D11 and D3D12 rasterization.** Pixel centers are at +0.5 and vertices are on whole pixels, so the centers hit texel centers exactly. The filtered read quantized its weights, so a UV a rounding error away from a texel center moved weight to a neighbour, and the rounding depended on the atlas position. | No filter, so no weights. E2E: the decoy history on D3D11 and D3D12, hardware and WARP, at 1, 1.5 and 2x. On this PC the old filtered read showed no difference in any of 24 probe cases (sides 160, 256 and 1024, four scales, D3D11 and D3D12), so the CI failure in D-50 is not reproduced here. |
| 7 | **Metal rasterization.** The same pixel-center rule applies, and its filter precision differs. | The same exact read. Covered by the E2E case in CI on the macOS runner, not on this PC. |

## macOS memory: what the 4 MB "graphics" regions are (M3 Pro, `mac-release`, stress scene)

The stress scene's `phys_footprint` 8 s after start is 357 to 372 MB (limit 150 MB). `vmmap` shows about 187 MB as "Owned physical footprint (unmapped) (graphics)" in 4 MB regions. They are not mapped into the process, so `vmmap` does not list them one by one, and `footprint --unmapped` needs root.

**The Dawn staging hypothesis is wrong.** Dawn's `DynamicUploader` has 4 MiB ring staging buffers (`kRingBufferSize`) that `wgpuQueueWriteBuffer` uses on Metal, and it frees them only when the completed serial advances (`Deallocate(lastCompletedSerial)`, run from the device tick). The frame loop never calls `wgpuDeviceTick`, so that looked like a leak. Tested, each change alone and together, none moved the 187 MB:

| Experiment | Graphics regions |
| --- | --- |
| `wgpuDeviceTick` after every present | 187 MB, no change |
| Replace `wgpuQueueWriteBuffer` with persistently mapped MapWrite buffers (3-slot ring, `BufferMapExtendedUsages`) | 187 MB, no change |
| Wait for `wgpuQueueOnSubmittedWorkDone` every frame | no change |
| Skip every draw and every buffer write (clear pass, submit, present) | about 106 MB, partly purgeable |
| Skip the whole frame | 0 regions, 130 MB total |
| Acquire and present only, no pass | 173 MB at 1 s, falls to 98 MB |
| `--static` (no frames after the first) | 184 MB, purgeable after about 1 s idle, footprint settles at 141 MB |
| Headless, offscreen, no drawable | 188 to 193 MB; scale 0.5/1/2/3 gives 185/193/270/351 MB |

`MTLDevice.currentAllocatedSize` is only 68 MB, so the rest is driver-internal GPU memory that Metal resources do not account for. It appears within the first second of continuous submitted frames, it stays dirty while the GPU never goes idle, and it grows with the render target size. The exact owner is **unproven**; xctrace's Game Memory template hung and was killed. The tick and the persistent ring were not shipped: they changed nothing and cost code.

**Drawable cap.** `SCX_MAX_DRAWABLES=2` (or `3`, the default the system already uses) sets `CAMetalLayer.maximumDrawableCount` in `surface_mac.mm`. Unset leaves the system value. It is off by default: two drawables can add latency or stall the present when the GPU is behind, which was measured only for memory (live: IOSurface 59 to 40 MB, footprint 368.3 to 348.1 MB; signals 372.2 to 366.9 MB, whose runs vary by 20 MB), not for frame pacing.
