# scx-gpu

The Dawn renderer (D3D12 through the C `webgpu.h`). Windows only for now. Painting reads only the `Scene` it is given (D-23). Use it from one thread.

- `scx::gpu::Renderer::create(native_handle, size)`: instance, adapter, device, surface and pipelines. Prefers a hardware adapter; falls back to the D3D12 WARP software adapter. `SCX_GPU_ADAPTER=warp` forces WARP.
- `Renderer::adapter()`: description, backend and kind of the adapter in use.
- `Renderer::resize(size)`: reconfigures the surface. A zero size pauses rendering.
- `Renderer::upload_atlas(size, r8_pixels)`: copies the glyph atlas.
- `Renderer::render(scene, capture)`: draws, presents, and optionally returns the presented frame as a tightly packed RGBA8 `Image`.
- `Renderer::first_error()`: the first validation or device-lost message.
- `Scene`: clear color, `RectInstance`s (rect, radius, fill) and `GlyphInstance`s (rect, uv, color).

Rounded rectangles are one instanced draw with an SDF fragment shader (WGSL). Blending is done in sRGB-encoded space on an 8-bit UNORM target, so colors reach the screen unchanged.

Dawn's D3D12 backend loads `dxcompiler.dll`, `dxil.dll` and `d3dcompiler_47.dll` from the executable's directory. `scx_copy_d3d_runtime(target)` in `third_party/CMakeLists.txt` copies them from the Windows SDK after each build.
