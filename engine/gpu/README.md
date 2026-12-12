# scx-gpu

The Dawn renderer (D3D12 on Windows, Metal on macOS, through the C `webgpu.h`). Painting reads only the `Scene` it is given (D-23). Use it from one thread.

- `scx::gpu::Renderer::create(native_handle, size, GpuOptions = {})`: instance, adapter, device, surface and pipelines. Prefers a hardware adapter; on Windows it falls back to the D3D12 WARP software adapter, and `SCX_GPU_ADAPTER=warp` forces WARP. On macOS the adapter is the Metal GPU and there is no software fallback: with no Metal device, `create` fails with "no GPU adapter: ...; this platform has no software GPU adapter", and `SCX_GPU_ADAPTER=warp` fails the same way. The prebuilt Dawn has only the Metal backend, so a software path would need Dawn's SwiftShader (Vulkan) backend, which the nightly does not include.
- `GpuOptions{backend, compiler}`: `Backend::kD3D12` or `kD3D11` (Windows; `kDefault` lets Dawn pick D3D12) and `ShaderCompiler::kFxc` (default) or `kDxc`. A field left at its default reads `SCX_GPU_BACKEND=d3d12|d3d11` and `SCX_D3D_COMPILER=fxc|dxc`. An unknown backend name fails `create` with a message. D3D11 and D3D12 draw identical pixels here (E2E `rune-hello backends`).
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
