# scx-headless

Offscreen rendering and the replay tool, so every behavior can be checked without a window (D-18).

- `FrameRenderer` (`scx/headless/frame_renderer.h`): layout, paint, glyph atlas upload and render for one `tree::Document`. It works on a windowed `Renderer` and an offscreen one alike, so a snapshot is what a window shows. `device_size` rounds a logical size times the scale to whole pixels.
- The offscreen target lives in `scx-gpu`: `gpu::Renderer::create_offscreen()` has the same adapter selection (`SCX_GPU_ADAPTER=warp` works), pipelines and readback as the windowed renderer, with no window or surface. The target texture is BGRA8Unorm, the format the window surface uses, so colors match.
- `scx-ops-replay`: reads binary op scripts, applies each record to one document and prints one JSON line per record: status (`applied`, `pending`, `rejected`, or `taken`/`refused` for a flushed chunk), the reason name, counts, the node count and a hash of the tree dump. `--tree out.json` writes the final tree.

```
scx-ops-replay [--tree out.json] [--size WxH] [--font file] script.bin...
```

A script is a sequence of records: `u32 kind, u32 wordCount, u32 stringBytes`, then `wordCount` u32 words (the whole buffer including its 5-word header, so a script can lie about magic, version and cursors), then the string bytes padded to 4. Kind 0 loads the record into the op buffer and applies it; kind 1 loads it and flushes it as a chunk. `tools/e2e/ops.ts` writes them.

The plan's `--scene`, `--at`, `--script` and `--trace` flags are Phase 1. The example's flags (`--snap`, `--tree`, `--size`, `--scale`) are in `examples/hello-tree`.
