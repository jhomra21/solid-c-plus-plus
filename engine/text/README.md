# scx-text

Shapes one line of Latin text and rasterizes its glyphs. FreeType and HarfBuzz are built from the pinned sources (D-15). Hinting is off.

- `scx::text::FontEngine::load(font_file)`: loads a TrueType or OpenType file.
- `FontEngine::shape(utf8, pixel_size, weight, TextRef* ref)`: returns a `TextLayout` (`GlyphQuad`s in device pixels relative to the pen, atlas uv, `width`, `ascent`, `descent`). A glyph whose bitmap is empty, such as a space, gets no quad. The pointer is valid until the next call on the engine.
- `FontEngine::measure(utf8, pixel_size, weight)`: the same width, ascent and descent, with no atlas work. `measure` and `shape` share one cache entry made by one shaping function, so layout and paint cannot disagree.
- Text cache (D-46): an LRU of shaped lines keyed by text, face, size in 26.6 units and weight, bounded in bytes (`kDefaultTextCacheBytes`, 8 MiB; `set_cache_budget`). A `TextRef` (id, epoch) lets a node skip the lookup; the epoch changes on a scale change or atlas reset. `cache_stats()` returns hits, misses, evictions, bytes and entries. The failure modes are listed in `font_engine.h`.
- `FontEngine::begin_frame(scale)`: a scale change resets the atlas and clears the cache. A full atlas is reset once and the whole frame is repainted (`atlas_reset_since_frame()`, `begin_retry()`).
- Sizes and rounding: a pixel size is rounded to 26.6 units (1/64 px). A size of 0 units draws no glyphs. Any other size under 1 px is shaped at its own size, and its glyphs are rendered at 1 px, FreeType's minimum. Each glyph is rendered at a whole-pixel pen position into a bitmap of whole pixels.
- `FontEngine::metrics(pixel_size, weight)`: ascent, descent, max advance and ink bounds, used to cull text before shaping.
- `FontEngine::atlas()`: an `AtlasView` of the 1024x1024 R8 atlas. `version` changes when pixels change.

Scope for Phase 0: one font, one line, left to right.
