# scx-text

Shapes lines and paragraphs of text and rasterizes their glyphs. FreeType and HarfBuzz are built from the pinned sources (D-15). Hinting is off.

- `scx::text::FontEngine::load(font_file)`: loads a TrueType or OpenType file.
- `FontEngine::shape(utf8, pixel_size, weight, TextRef* ref)`: returns a `TextLayout` (`GlyphQuad`s in device pixels relative to the pen, atlas uv, `width`, `ascent`, `descent`). A glyph whose bitmap is empty, such as a space, gets no quad. The pointer is valid until the next call on the engine.
- `FontEngine::measure(utf8, pixel_size, weight)`: the same width, ascent and descent, with no atlas work. `measure` and `shape` share one cache entry made by one shaping function, so layout and paint cannot disagree.
- Text cache (D-46): an LRU of shaped lines keyed by text, face, size in 26.6 units and weight, bounded in bytes (`kDefaultTextCacheBytes`, 8 MiB; `set_cache_budget`). A `TextRef` (id, epoch) lets a node skip the lookup; the epoch changes on a scale change or atlas reset. `cache_stats()` returns hits, misses, evictions, bytes and entries. The failure modes are listed in `font_engine.h`.
- `FontEngine::begin_frame(scale)`: a scale change resets the atlas and clears the cache. A full atlas is reset once and the whole frame is repainted (`atlas_reset_since_frame()`, `begin_retry()`).
- Sizes and rounding: a pixel size is rounded to 26.6 units (1/64 px). A size of 0 units draws no glyphs. Any other size under 1 px is shaped at its own size, and its glyphs are rendered at 1 px, FreeType's minimum. Each glyph is rendered at a whole-pixel pen position into a bitmap of whole pixels.
- `FontEngine::metrics(pixel_size, weight)`: ascent, descent, max advance and ink bounds, used to cull text before shaping.
- `FontEngine::atlas()`: an `AtlasView` of the 1024x1024 R8 atlas. `version` changes when pixels change.

`shape`, `measure(utf8, pixel_size, weight)` and `cached(TextRef)` take one line of Latin text, left to right. Only `scx-text-lab-cli` still calls `shape`; the tree uses paragraphs.

## Paragraphs

`scx/text/paragraph.h` (plans/phase-3-design.md, 4.1) lays out any valid UTF-8 text: mixed directions, faces chosen for each cluster, line breaks, alignment and an ellipsis.

- `FontEngine::layout(utf8, TextStyle, LineSpec, LayoutRef* ref)`: returns a `Layout`, never null and good until the next `begin_frame` or `reset_text`. Sizes are whole pixels and advances are 26.6 integers, so every machine gives the same numbers.
- `FontEngine::measure(utf8, TextStyle, LineSpec)`: the size of that layout, from the same cache entry.
- `FontEngine::cached(ref, TextStyle, LineSpec)`: the layout a ref names, if it is still there and for this style and these lines. The text is not read. The owner of the ref sets it to `{}` when the text changes. Without the style and the lines, for an owner that knows they have not changed either, it is one lookup by a number.
- `FontEngine::measure_lines(utf8, TextStyle, LineSpec)`: the number of lines, the widest one in 1/64 px, how far ink goes past a line, and whether a line goes from right to left. The tree measures with it. The shapes are kept and the layout is not, since most texts a tree measures are never on the screen. `expect_scale` says at which scale the texts will be painted; see "Cache".
- `LineSpec::break_size_units` and `break_width_units`: break the lines as at another size. The tree measures at scale 1 and paints at the scale of the screen with the same breaks (engine/tree/README.md). See "Lines at another size" for how wide such a line can be.
- `Layout::glyphs(line)`: a line's quads, as `PlacedGlyph`. `quad(texel)` gives the `GlyphQuad`. Glyphs are rasterized here and not before.
- `Layout::stops`, `hit`, `caret_rect`, `selection_rects`, `line_of`: carets and selections in pixels (`caret.cc`), made when asked and not kept.
- `scx/text/segment.h`: grapheme and word boundaries, and UTF-16 offsets.
- The faces of the engine are one chain. The face nearest to the weight comes first and sets the height of every line; a cluster that it does not cover goes whole to the first face that covers it, and emoji go to a color face first.

The steps and their files: levels (`bidi.cc`), runs of one face, script and level (`itemize.cc`), HarfBuzz (`shape.cc`), line breaks and visual order (`line_break.cc`), places, sizes and quads (`paragraph.cc`).

### Lines at another size

A line that is broken at one size and painted at another can be a little wider than its room, because advances are rounded at each size. It is never wider than this, in 1/64 px:

`room × r + n × (1 + r)`

`r` is the painted size over the size it was broken at, `room` is `break_width_units` and `n` is the number of glyphs on the line.

- HarfBuzz rounds the advance of a glyph and its kerning to whole units, each by half a unit at most, so a glyph is off by one unit at most at each size. The line that fitted can have been up to `n` units longer than it was counted, which the size makes `n × r`. Painting adds up to `n` more.
- A line of one cluster that is wider than its room has no such bound: it is never broken.
- `r` is the scale of the screen but for the rounding of both sizes to 1/64 px, and the tree gives one unit of room more than its box has. For 16 px text at scale 1.25 and 100 glyphs on a line the bound is 3.5 px. That is the worst case: most roundings cancel.
- `[lines-stay-in-width]` in `tools/e2e/text-wrap.test.ts` holds painted lines to it at the scales 1 to 2.

### Carets

- A caret stop is the edge of a grapheme cluster. A ligature of several clusters is divided evenly; the caret positions a font may have for it are not read.
- Two clusters next to each other share one stop, which is downstream. At a line wrap, at the end of a paragraph and where the direction changes, the end of the cluster before (upstream) and the start of the one after (downstream) are apart.
- An offset that no caret can have counts as the start of its cluster; one in text that is left out counts as the end of what is shown.
- White space that hangs past a line has stops and is part of a selection, so both can be outside the box.
- An empty line has one stop and no selection rectangle.

What a caret move costs in a text of N bytes, counted in the code and not timed:

| Step | Reads |
| --- | --- |
| `FontEngine::layout` with a `LayoutRef` | N bytes, one comparison with the key. Without the ref also a hash of N bytes. A layout that is kept for the frame costs nothing. |
| `line_of` | a binary search over the lines |
| `caret_rect`, `stops`, `hit` | the clusters of one line. The paragraph is shaped again if its shape was dropped |
| `next_grapheme`, `prev_grapheme` | the clusters around the offset, from 64 bytes up |
| `next_word`, `prev_word` | the paragraph around the offset, and the next one at its end. One allocation of the paragraph's length for each |
| `utf16_to_byte`, `byte_to_utf16` | everything before the offset |

### Cache

`LayoutCache` has four lists, each in order of use:

| List | Key | Holds |
| --- | --- | --- |
| shapes | a paragraph's text, size, face weight, direction | its glyphs. The wrap width is not in the key, so a new width shapes nothing |
| lines | that, and the paragraph's line spec | the broken lines of one paragraph of a text with several |
| layouts | the whole text, its style and `LineSpec` | lines and runs in place, the size and the ink. Measuring needs nothing else |
| quads | the layout | glyph quads in whole pixels (`PlacedGlyph`, 16 bytes), made again when the atlas was emptied. A layout of one line holds its quads itself and has no entry here |

- **Spare shapes.** At a scale other than 1 the tree measures a label at one size and paints it at another, and needs neither shape again: a label of one line that fits has the same line at every width, and its quads are kept. Such a shape is a spare one, and only the last 64 are kept, however much room the budget has. They are for the next question about the same text: a parent asks a child for its natural width first and then for its lines in the room it has. A shape that lines were broken or cut with for a room is never a spare one, because the next width asks for it. So a label that no longer fits is shaped once more, when it first wraps, and not again. At scale 1 measuring and painting share a shape, and there are no spare ones. Spare shapes that go are not counted as evictions.
- **Line breaks are found late.** A shape knows its clusters from the start, and where a line may start only once a line is broken to fit. Most labels never get there.
- **A use that is only noted.** A layout that is found by its ref alone is marked with the frame and stays where it is in the order of use, which saves the writes to its neighbours for each text in each frame. It is put in front at its next use after 16 frames. When something has to go before that, a layout at the old end that was used in this frame or the one before, and since it was last moved, goes to the front first, each at most once in a frame. So the order of use can be wrong by up to 16 frames, and only among layouts that are not on the screen any more: one seen last in frame 15 can go before one seen last in frame 2. Layouts that moved up together keep the order they had. One that was seen in the frame before and moved up in this one waits for the next frame, so the cache can be over its budget for one frame longer. What this frame uses is never dropped for it, and the same calls always drop the same entries.
- Entries of one text share its key (`TextIdentity`), so its bytes are stored once. A lookup compares the caller's text and copies nothing; a hit allocates nothing.
- Over the budget, entries go in this order, each group oldest first:
  1. Lines and layouts that were left behind, a layout with its quads. When a text gets a layout it did not have in use (a new `LineSpec`, or an old one again), its layouts that this frame did not use are left behind. A window resize leaves one for each text and width, and nothing asks for them again. Without this rule they pushed out the shapes, and every frame of a resize shaped every text again.
  2. Shapes of texts of one line whose quads are made. Nothing needs such a shape until the text gets another width or the atlas is emptied.
  3. Other shapes and quads, because a layout can be measured without them and they can be made again from the key.
  4. Other lines and layouts. A layout of one line loses its quads first and goes after that. A text that is not asked for, because nothing changed or it is off the screen, keeps its layout until here.
- A left layout that is asked for again is like any other from then on. Two nodes that show one text at two widths keep both layouts, as long as one frame asks for both.
- Dropping an entry takes the same time however many there are: the left ones are in a list of their own, and a text's versions are in a chain in order of use, so none is searched for. This costs 48 bytes in each lines and layout entry (a flag, three pointers and two frames) and one record for each text (40 bytes and its map node); 96 bytes for each entry are counted for the record.
- An entry used in this frame stays for the whole frame, even past the budget, and the next `begin_frame` gives the excess back. One exception: shapes and lines (never layouts) are dropped within a frame that is more than `kMaxFrameOverdraftBytes` over. The shape used last stays then too, because the next line painted is most likely from it.
- A single paragraph whose shape, layout and painted quads do not fit the budget together is shaped again in each frame that paints a line not painted before, such as while scrolling through it. With the default budget, 16 px text and a width of 600 px this started at about 370,000 bytes of Latin and 345,000 bytes of Hebrew (190,000 letters) when a quad took 32 bytes; it takes 16 now, and the limits were not measured again. A text of many paragraphs is shaped whole in each frame of a resize when its shapes do not fit: from about 300,000 bytes in paragraphs of 400 (measured 2027-01-01, 12 frames: 130 ms for 300 KiB and 665 ms for 350 KiB).
- The lines of `shape` and these lists share the one budget (`set_cache_budget`). Either may use all of it while the other is empty, and each can always have half.
- `TextCacheStats::texts_read` counts the lookups and measurements that read a text. A text that did not change is found by its ref and reads none.

### Limits

`scx/text/limits.h` has the numbers. Text past 1 MiB is left out at a cluster boundary and the layout says `truncated()`. A paragraph over 64 KiB is shaped in pieces, cut between clusters, with the text around each piece given to HarfBuzz as context. A glyph that cannot be in the atlas is left out and keeps its advance. Positions in a line are 32-bit numbers of 1/64 px, so a run of glyphs that starts more than 33,554,431 px from the start of its line is drawn from that place (`kMaxPenPixels`).

The ways this can fail, each with its test, are listed in `tools/e2e/text-layout.test.ts`; the tests run `scx-text-lab-cli` (engine/text-lab-cli/README.md).

## Libraries and data

Every one is pinned with its SHA-256 in `deps.lock.json` and built by `third_party/CMakeLists.txt`, natively and for WebAssembly.

| Library | Version | Use | License | Unicode | Where the Unicode version is written |
| --- | --- | --- | --- | --- | --- |
| HarfBuzz | 15.2.0 | shaping, the script of a code point (UAX #24) | Old MIT | 18.0.0 | `src/hb-ucd-table.hh`, header |
| SheenBidi | 3.1.0 | embedding levels and line reordering (UAX #9) | Apache-2.0 | 18.0.0 | `Tools/Unicode/DerivedBidiClass.txt` and `BidiBrackets.txt`, headers |
| libunibreak | 8.0.1 | line breaks (UAX #14), grapheme and word breaks (UAX #29) | zlib | 17.0.0 | `src/linebreakdata.c` and `src/graphemebreakdata.c`, headers |
| FreeType | 2.15.0 | glyph bitmaps | FTL | none | |

SheenBidi is built with one fix that its next release will have (`third_party/patches/sheenbidi-l1-reset.patch`).

libunibreak is one Unicode version behind the others. They can disagree about characters added in Unicode 18.0 only: such a character breaks lines as an unknown one until libunibreak is updated.

`tools/e2e/text-conformance.test.ts` holds the engine to the Unicode conformance files (pinned in `deps.lock.json`). Levels and order (861,948 cases), grapheme clusters (766) and words (1,944) are equal in every case. Line breaks are equal in 17,819 of 19,338. The others have one of two reasons, which the test checks for each of them:

- 1,377 cases let a line end inside a grapheme cluster, such as between a space and a combining mark. The engine never does.
- 142 cases are about small kana and the long vowel mark. The engine lets a line start with one, which is `line-break: normal` in CSS; the file is for `strict`.

`src/emoji_data.inc` holds the code points with Emoji_Presentation, from Unicode 18.0.0's `emoji-data.txt` (UTS #51, pinned as `unicode_emoji_data`). `bun run text:generate` writes it, and `bun run text:check` fails when it is not what the pinned file gives.

SheenBidi's license asks that its `NOTICE` goes with every copy. An app that ships the engine has to show this text:

> SheenBidi
> Copyright (C) 2014-2026 Muhammad Tayyab Akram
>
> This product includes software developed by Muhammad Tayyab Akram.
