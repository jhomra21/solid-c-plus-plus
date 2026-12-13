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

## Changing how per-frame data reaches the GPU: what can break (D-53)

Written before the code, as the rule asks. It covers any change to `upload_instances` (the viewport, rect and glyph writes): a mapped staging ring, `CopyBufferToBuffer`, direct-mapped vertex buffers, or a different write path. The code that came out of it is `frame_slots.cc`, used only when `GpuDevice::mappable_instances` is true (Metal on unified memory).

| # | How it fails | What stops it |
| --- | --- | --- |
| 1 | **The CPU overwrites a buffer the GPU is still reading** (a race). With a ring of N slots, frame N+k writes the slot the GPU is still drawing from, so a frame shows the next frame's instances, or a torn mix. | A slot is written only while its `mapped` flag is true, and that flag is set only by the `MapAsync` callback, which Dawn resolves after the last submit that used the buffer has finished (Dawn's map-after-use rule). A slot that is not mapped is never touched. The slot's buffer is also never destroyed while in flight: it is replaced only when it is mapped. E2E: a scene that changes every frame is drawn with the mapped path and with `SCX_MAPPED_UPLOAD=off` (`wgpuQueueWriteBuffer`); the pictures must be byte-identical frame by frame. |
| 2 | **Map callbacks never fire without event processing.** `AllowProcessEvents` callbacks run only inside `wgpuInstanceProcessEvents`, so a ring that never calls it never gets a slot back. | `FrameSlots::acquire` calls `wgpuInstanceProcessEvents` first, every frame. If every slot is still in flight it adds slots up to 8, and past that waits (`pump_events`, 20 s) for the oldest, then fails the frame with a message. It never falls back to `wgpuQueueWriteBuffer`: that call brings back the cost this change removes. |
| 3 | **Frame pacing changes.** A path that waits turns CPU/GPU overlap into a stall and p99 `frame` grows. | The normal path never blocks: it takes the oldest mapped slot, or makes a new one (mapped at creation, so ready at once). Measured: `work` and `frame` p50/p95/p99 over 2,000 frames, before and after (section below). |
| 4 | **D3D11 and D3D12 on Windows.** The extra usages exist only where Dawn offers `BufferMapExtendedUsages`; D3D's upload heaps differ, and D3D11 has no persistently mapped staging buffer. A path tuned on Metal may be wrong or slower there. | `mappable_instances` is set only for the Metal backend (`device.cc`), so Windows keeps `wgpuQueueWriteBuffer` unchanged. Windows memory is not measured here; the parent measures it. CI runs the Windows build and E2E, which draw through the old path. |
| 5 | **The WASM build shares the renderer.** In the browser `mapAsync` is a promise that settles on a later task, and nothing can block. | `device_wasm.cc` never sets `mappable_instances`, so the browser keeps `wgpuQueueWriteBuffer` (the browser stages it itself). `frame_slots.cc` compiles for WASM but is never called. The wasm CI job builds and runs the Helium E2E. |
| 6 | **Headless snapshots.** `render(scene, true)` draws one frame and reads it back; a path that needs an earlier frame's callback would have no ready slot, or return a stale slot's picture. | A snapshot is a normal frame: the first slots are created mapped, so no earlier frame is needed. The slot is mapped again after the submit, and the readback waits for the same submit. E2E: every headless snapshot is byte-identical to the one taken before the change. |
| 7 | **The on-demand idle path (D-40).** No frame runs while idle, so nothing calls `ProcessEvents`, and the slot written just before the idle stays unmapped. | The slot is picked at the start of the next frame, after `ProcessEvents`. The callback needs a finished GPU submit, not a frame, so it is ready after an idle. No timer is added. The idle E2E (no redraw, near-zero CPU) must still pass. |
| 8 | **Memory grows.** A ring that makes a bigger buffer every frame, keeps old sizes, or leaks a callback. | A slot's buffer grows by powers of two and is replaced only when too small, as `ensure_capacity` did. At most 8 slots. Each map callback owns one reference to the slot's flag and frees it, so a callback that outlives the renderer touches only that flag. Footprint at 8 s is measured, and the on-demand E2E runs more than 2,000 frames with a fixed scene. |
| 9 | **A frame that fails after the write** leaves a slot unmapped for ever. | `SlotRelease` in `Renderer::Impl::frame` maps the slot again however the frame ends (after the submit, or on an early return). |
| 10 | **The glyph atlas is replaced** and a slot's glyph bind group still points at the old texture. | `Pipelines::atlas_generation` counts replacements. A slot remakes its glyph group when its stored generation differs. |
| 11 | **The unsafe-API toggle widens something else.** Dawn offers `BufferMapExtendedUsages` only to an instance with `allow_unsafe_apis`. | The toggle is set on macOS only, and the only unsafe feature requested is that one. The renderer does not use any other unsafe API. |

## macOS memory: the 72 MB is the blit encoder behind `wgpuQueueWriteBuffer` (D-53)

Measured on an M3 Pro (macOS 27.2, 120 Hz), window 1440x900 pt at 2x, so the drawable is 2880x1800. `phys_footprint` is read in-process or by `bun run bench` 8 s after launch.

**Cause.** On Metal, `wgpuQueueWriteBuffer` is not a memcpy into the buffer. For a Vertex or Uniform buffer, Dawn makes it `MTLStorageModePrivate` (`BufferMTL.mm:71-75`; only MapRead/MapWrite buffers are `Shared`), copies the data into a 4 MiB staging ring (`DynamicUploader.cpp:79-155`, called from `BufferBase::UploadData`, `Buffer.cpp:1212-1228`), and records the copy with a `MTLBlitCommandEncoder` in the frame's command buffer (`Device::CopyFromStagingToBuffer`, `DeviceMTL.mm:331-358`, via `CommandRecordingContext::EnsureBlit`, `CommandRecordingContext.mm:103-113`). Any blit encoder in a frame that keeps presenting costs about 72 MB more of driver-side graphics memory at this size. Three bare Dawn runs show it is the encoder, not the data:

| Bare Dawn variant (each writes per frame, draws 4,000 instances, Fifo, 2880x1800) | Footprint at 8 s, MB (3 runs) |
| --- | --- |
| Clear only | 194, 197, 197 |
| Draw, never write | 195, 198, 198 |
| `wgpuQueueWriteBuffer` 128 KB (scx today) | 274, 274, 271 |
| Three buffers written, one `WriteBuffer` each | 271, 275, 275 |
| `WriteBuffer` plus `wgpuDeviceTick` and `ProcessEvents` each frame | 274, 274, 274 |
| Ring of 3 `MapWrite|CopySrc` staging buffers, `MapAsync` reuse, `CopyBufferToBuffer` into the vertex buffer | 271, 271, 267 |
| A buffer created `mappedAtCreation` each frame, then copied | 270, 270, 270 |
| **No data at all**: one 256-byte `CopyBufferToBuffer` in its own command buffer each frame | 271, 271, 271 |
| Draw only, plus one 16-byte `WriteBuffer` each frame | 274, 274, 274 |
| Direct: ring of 3 `MapWrite|Vertex` buffers (Shared), written by the CPU, no copy | 199, 195, 199 |
| Same, 1 MB per frame | 203, 203, 203 |
| Same, plus one 16-byte `WriteBuffer` each frame | 275, 275, 275 |

Write size, the staging ring, tick, event processing and the number of buffers make no difference: a blit per frame costs the memory, and a Shared buffer the CPU writes directly costs none. Why the driver holds 72 MB for a blit encoder is **not known**; the source shows only where the blit comes from. The earlier "persistently mapped ring changed nothing" result was inside scx, where the 16-byte viewport `WriteBuffer` stayed (last row), and `BufferMapExtendedUsages` is an unsafe feature that Dawn offers only to an instance with `allow_unsafe_apis` (`Features.cpp:310-314`, `PhysicalDeviceMTL.mm:813-819`), so that attempt may not have had the feature at all.

**Dawn toggles.** None in `Toggles.cpp` touches staging or the ring on Metal (`DynamicUploader`'s 4 MiB ring and the 16 MiB submit threshold, `DynamicUploader.cpp:43, 165`, are constants). `allow_unsafe_apis` only unlocks the feature used above.

**The fix.** `frame_slots.cc`: on a Metal device with `BufferMapExtendedUsages`, one `Vertex|Uniform|MapWrite` buffer per slot holds the viewport, the rect instances and the glyph instances. The CPU writes it, unmaps it, the frame draws from it, and `MapAsync` maps it again. A frame then has no blit. `SCX_MAPPED_UPLOAD=off` restores `wgpuQueueWriteBuffer`, to measure with and without in one binary. Windows and the browser keep `wgpuQueueWriteBuffer`. The one-time atlas `WriteTexture` still blits once; a `--static` run stays at 142 MB either way.

Footprint varies by about 15 MB between sessions with this scene (V8 heap, malloc), so read the difference as a range: 86 to 119 MB over five comparisons, all under the limit.

**Result** (stress-daw, `bun run bench`, median of 3, footprint at 8 s, MB; bare Metal window of the same size animating: 194.2):

| | `SCX_MAPPED_UPLOAD=off` | Mapped upload | scx minus bare Metal (limit 150) |
| --- | --- | --- | --- |
| `--meters live` | 355.7 | 282.5 | 88 |
| `--meters signals` | 374.4 | 298.4 | 104 |
| Same, later in the day on the final commit (`bench:mem-limit`, bare Metal 194 to 197) | | live 294.3 and 294.6; signals 313.2 | 97, 101 and 119 |
| `--meters live --static` | 141.8 | 142.1 | |

`work` and `frame` p50/p95/p99 in ms (median of 3 runs of 2,000 frames after 300 warm-up, Fifo): live `work` 1.22/2.00/2.18 before, 1.23/1.93/2.11 after; `frame` 8.02/9.32/9.72 before, 8.00/9.30/9.71 after. Signals `work` 1.57/2.38/2.60 before, 1.50/2.32/2.52 after; `frame` 7.99/9.37/9.77 before, 8.02/9.38/9.71 after. No frame work regressed. `bun run bench:mem-limit` repeats the comparison, including the bare Metal run (`tools/bench/darwin/bare_metal_mac.mm`).

Measured earlier, still true: about 107 MB of the footprint is macOS's own (a bare Metal window shows it), and the V8 heap and malloc are scx's own.

**Drawable cap.** `SCX_MAX_DRAWABLES=2` (or `3`, the default the system already uses) sets `CAMetalLayer.maximumDrawableCount` in `surface_mac.mm`. Unset leaves the system value. With 2 the unloaded app runs at about 60 fps (frame p50 16.4 ms with 1.2 ms of work, because every frame waits for a drawable) and saves 5 to 8 MB, so it stays off.
