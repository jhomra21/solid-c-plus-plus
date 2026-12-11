# scx-text

Shapes one line of Latin text and rasterizes its glyphs. FreeType and HarfBuzz are built from the pinned sources (D-15). Hinting is off.

- `scx::text::FontEngine::load(font_file)`: loads a TrueType or OpenType file.
- `FontEngine::shape(utf8, pixel_size)`: returns a `TextLayout`: `GlyphQuad`s (device-pixel rect relative to the pen, atlas uv), line `width`, `ascent`, `descent`.
- `FontEngine::measure(utf8, pixel_size)`: the same width, ascent and descent as `shape`, from shaping alone, so layout can measure without touching the atlas.
- `FontEngine::atlas()`: an `AtlasView` of the 1024x1024 R8 atlas. `version` changes when pixels change.

Scope for Phase 0: one font, one line, left to right.
