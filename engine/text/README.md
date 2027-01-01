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

## Libraries and data

Every one is pinned with its SHA-256 in `deps.lock.json` and built by `third_party/CMakeLists.txt`, natively and for WebAssembly.

| Library | Version | Use | License | Unicode | Where the Unicode version is written |
| --- | --- | --- | --- | --- | --- |
| HarfBuzz | 15.2.0 | shaping, the script of a code point (UAX #24) | Old MIT | 18.0.0 | `src/hb-ucd-table.hh`, header |
| SheenBidi | 3.1.0 | embedding levels and line reordering (UAX #9) | Apache-2.0 | 18.0.0 | `Tools/Unicode/DerivedBidiClass.txt` and `BidiBrackets.txt`, headers |
| libunibreak | 8.0.1 | line breaks (UAX #14), grapheme and word breaks (UAX #29) | zlib | 17.0.0 | `src/linebreakdata.c` and `src/graphemebreakdata.c`, headers |
| FreeType | 2.15.0 | glyph bitmaps | FTL | none | |

libunibreak is one Unicode version behind the others. They can disagree about characters added in Unicode 18.0 only: such a character breaks lines as an unknown one until libunibreak is updated.

`src/emoji_data.inc` holds the code points with Emoji_Presentation, from Unicode 18.0.0's `emoji-data.txt` (UTS #51, pinned as `unicode_emoji_data`). `bun run text:generate` writes it, and `bun run text:check` fails when it is not what the pinned file gives.

SheenBidi's license asks that its `NOTICE` goes with every copy. An app that ships the engine has to show this text:

> SheenBidi
> Copyright (C) 2014-2026 Muhammad Tayyab Akram
>
> This product includes software developed by Muhammad Tayyab Akram.
