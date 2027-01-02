# Phase 3 design: text, editing and IME

Status: approved by the owner on 2026-12-31 (D-73), who chose the recommended answer to every question in section 8.
Written 2026-12-31 against master `93c37be`. Rune reference: `anomalyco/rune` at `fe9b5cfd`. Solid guidance: `solidjs/solid` main, `packages/solid/CHEATSHEET.md` and `documentation/solid-2.0/01-reactivity-batching-effects.md`.
Reviewed by the parent agent the same day, which corrected the points listed in section 11.
Every outside fact used here names its source. Facts that could not be checked are marked "unverified" where they appear and are collected in section 9. There are no calendar estimates in this document.

## 1. Goal and exit criteria

Phase 3 turns "one font, one line, left to right" (`engine/text/README.md`) into text an application can ship: paragraphs in any bundled script that wrap, align and truncate; text the user can select and copy; a `TextInput` the user can type into with an input method; and the keyboard and focus base that Phase 4 extends. It also delivers the engine parts that Scx-launch L1 (D-71, `plans/launcher.md`) needs.

Exit criteria. The first four are the plan's (`plans/native-engine-plan.md`, Phase 3); the rest are added by this design.

1. The text-lab golden set passes on both machines and in the browser: Latin, Arabic, Hebrew, Devanagari, CJK, emoji, mixed bidi (section 5.5).
2. Scripted IME sequences for Japanese and Pinyin give the expected committed text and tree dump, on native and in the browser.
3. 10,000 lines of cached text are laid out in under 4 ms (P1 in section 4.10).
4. Typing latency is one frame (P2).
5. The layout of every golden-set string is identical on Windows, macOS and WASM: same line breaks, glyph ids and glyph positions (rule `layout-identical-across-hosts`).
6. Wrapping text is never marked fixed-measure, proven by a planted bug and by `scx-layout-fuzz` (D-67).
7. No Phase 2 number regresses (P7), and the WASM code payload stays under 3 MB brotli (P5).
8. The hand checklist with real input methods (section 5.4) is filled in for macOS, Windows and Helium, and stored in the Phase 3 report.
9. The L1 engine parts work on both machines: global shortcut, hidden borderless window with no CPU use while hidden, typed letters reaching the search field, clipboard write (section 4.9).

Not in Phase 3, on purpose: `ScrollView` and wheel scrolling (Phase 4), Tab order and focus scopes (Phase 4), right-to-left mirroring of flex layout (only text direction is handled here), justified text, hyphenation, vertical text, rich text spans inside one `Text` (one style per text element stays, D-34), italic faces, password fields, spell checking, the accessibility mirror (D-10, its own phase), a `lang` prop for Han variant selection, word-based line breaking for scripts written without spaces (Thai, Lao, Khmer, Burmese need a dictionary; until then such text breaks only where UAX #14 or a too-long word forces it), and a composition event for JS.

## 2. Inventory: what exists today and what changes

| Area | Today (file) | Phase 3 change |
| --- | --- | --- |
| Shaping | `engine/text/src/font_engine.cc`: `shape()` hard-codes `HB_DIRECTION_LTR`, `HB_SCRIPT_LATIN`, language "en"; one face chosen by nearest weight. | Paragraph pipeline: bidi, script and font itemization, shaping per run, line breaking (4.1). `shape()` stays as a thin wrapper so Phase 2 callers and goldens do not move. |
| Text cache | `engine/text/src/text_cache.h`: LRU, 8 MiB, key `{text, face, units}` (D-46, D-48). | Two levels: shape cache and line cache, one shared byte budget (4.1.7). |
| Atlas | `engine/text/src/atlas.h`: one R8 shelf atlas. | Unchanged for outline glyphs. A second RGBA8 atlas for color glyphs, created on first use (4.3). |
| Fonts | `assets/fonts/Inter-Regular.ttf` (411,640 bytes), `Inter-SemiBold.ttf` (419,744 bytes). `--font-dir`, `--bold-font` flags; `scx_add_font` on WASM. | Font manifest, fallback chain, lazy fonts, system discovery as last resort (4.2). |
| Third party | `third_party/CMakeLists.txt`: FreeType 2.15.0 with PNG, zlib, brotli off; HarfBuzz 15.2.0 as one translation unit. | Adds SheenBidi and libunibreak; M5 adds HarfBuzz's raster library or libpng (owner question Q2). |
| Yoga measure | `engine/tree/src/layout.cc`: `measure_text` ignores width and mode, sets `YGNodeSetHasFixedMeasure(true)` for every text. | Honors width and mode. Fixed-measure only for `text_wrap: none` (4.1.6, D-67). |
| Text paint | `engine/tree/src/paint.cc`: `paint_text`, `text_origin`, `text_reach` (a byte-count guess used for culling). | Paints lines; culls by line; ink bounds come from the layout, `text_reach` is removed. |
| Schema | `schema/props.json`: types `view` (1), `text` (2); highest prop id 63. `schema/ops.json`: `command` op validated and ignored; twelve event kinds, only `press` delivered. | New type `text_input` (3), props 64 to 82, four new event kinds, commands `focus`, `blur`, `select` become active (4.8). |
| Events | `engine/tree/include/scx/tree/event_buffer.h`: five-word records (kind, node, x, y, time). | Same record. Key events put key and modifiers in the x and y words. Text goes to JS through a read, not through the record (4.8.3). |
| Platform | `engine/platform/include/scx/platform/window.h`: close, resize, expose, pointer down, up, cancel. No keys, focus, IME, clipboard, hide, borderless. Win32 calls `TranslateMessage` but sends `WM_CHAR` and `WM_KEYDOWN` to `DefWindowProc`. Cocoa `ScxView` handles `mouseDown` and `mouseUp` only. | Key, text, focus and pointer-move events; `TextInputHost`; `Clipboard`; `GlobalShortcut`; `hide()`, `activate()`, borderless windows (4.6, 4.7, 4.9). |
| Runner | `engine/scx`: `ScriptMachine` steps `pointer`, `wait`, `snap`, `tree`, `assert`. | Steps `key`, `type`, `ime`, `clipboard`, `window`, `shortcut`; new assert kinds (5.3). |
| WASM | `engine/wasm/src/exports_wasm.cc`, `engine/wasm/web/*.ts`: pointer only, no hidden input. | The one hidden `<textarea>` D-10 allows, key and composition exports, lazy font fetch (4.6.3, 4.2.4). |
| Solid | `packages/solid/src/events.ts`: `PressHandler = () => void` only. `packages/primitives`: `View`, `Text`, `Pressable`. | Key, focus, input handlers with typed payloads; reads; `TextInput`; new `Text` props (4.8.5). |
| Edit model | None. | New library `engine/edit` (`scx-edit`), as the plan names it (4.5). |
| CPU reference renderer | `plans/cpu-reference-renderer-design.md` section 3.10: Phase 3 needs "a new rule for any filtered or RGBA atlas read". R3 is on `origin/ci/ref-r3-blend`, R4 on `ci/ref-r4`, neither merged. | One new rule for color glyphs (4.3.4). Selection, caret and underline are box instances and need no rule. |

## 3. Reconciling the plan with decisions and findings

Each item is a place where the plan, a decision, Rune or a checked fact disagree. Items that change a settled decision are repeated as owner questions in section 8 and are not assumed.

- **R1. Cache key (D-46, D-48).** D-46 says the wrap width joins the text cache key when wrapping arrives. This design keeps the width out of the shaping key and puts it in a second, cheap cache, because shaping is the expensive step and a resize would otherwise reshape every paragraph. Rune does the same (`research/28-resize-rewrap.md`: re-breaking a shaped paragraph costs about 2 µs against about 30 µs to shape). The 8 MiB budget of D-48 stays and covers both levels. Question Q5.
- **R2. Color emoji and D-15.** D-15 says FreeType rasterizes glyphs on every platform. FreeType's documentation states that it does not render COLR v1 glyphs ("you need a dedicated graphics library", `freetype.org/freetype2/docs/reference/ft2-layer_management.html`), and bitmap emoji (CBDT, sbix) need libpng, which the build has off. Question Q2 offers the two ways out.
- **R3. Windows IME.** The plan says Text Services Framework. Rune ships IMM32 (`crates/rune-window/src/win32/ime/mod.rs`). Question Q3.
- **R4. Default wrapping.** Today a `Text` never wraps. Question Q4.
- **R5. V8 inspector.** D-44 mentions the inspector for "Phase 3", the plan puts DevTools attach in Phase 6, and `plans/phase-2-design.md` lists it as waiting. This design does not include it. Question Q6.
- **R6. System fonts.** The plan says "font fallback chain (CoreText for discovery only)". Rune uses system fonts for every script outside Inter (`crates/rune-text-fonts/src/fonts/fallback.rs`) and the browser's own fonts through Canvas 2D on the web (`web_fallback.rs`), so Rune's text differs per platform. D-15 asks for identical text everywhere and D-10 forbids drawing text with the browser. Question Q1.
- **R7. Scroll reads.** The plan's read list has `scrollOffset(id)`. A `TextInput` scrolls its own content to keep the caret visible, but that offset is internal in Phase 3; the read arrives with `ScrollView` in Phase 4.
- **R8. Text size limit.** `schema/ops.json` allows strings up to 16,777,216 bytes. Shaping that much on the main thread is unbounded work. This design lays out at most 1,048,576 bytes per text element (4.11). The protocol limit does not change.

## 4. Design

### 4.1 Text layout

Everything in this section lives in `engine/text` (`scx-text`). Text arrives as valid UTF-8: the batch decoder already refuses anything else (`bad_utf8` in `engine/tree/src`). All offsets inside the engine are UTF-8 byte offsets.

#### 4.1.1 Pipeline

A text element's content is split into **paragraphs** at mandatory breaks (UAX #14 classes BK, CR, LF, NL; CR LF is one break). Each paragraph goes through these steps, and the result is cached per paragraph, so an edit reshapes one paragraph and not the whole text. Rune recommends the same after measuring 12 ms per keystroke for whole-note reshaping at 50 KB (`research/27`).

1. **Bidi.** SheenBidi resolves embedding levels for the paragraph (UAX #9 rules P2 to I2). The base direction comes from the `direction` prop: `auto` uses the first strong character (P2, P3), falling back to left-to-right. The text SheenBidi reads is changed first where it has to be: each U+2068 becomes U+2066 or U+2067 in one pass over the paragraph, because SheenBidi looks for the end of every first-strong isolate by itself, which takes quadratic time when none is closed; U+001C to U+001E become U+001F, because they end a paragraph in UAX #9 and not in UAX #14.
2. **Script runs.** `hb_unicode_script` from HarfBuzz's built-in Unicode functions gives each code point's script (UAX #24). Characters with script Common or Inherited take the script of the preceding character, or of the following one at the start of the paragraph. Script_Extensions data is not used.
3. **Font runs.** For each extended grapheme cluster (UAX #29), the first face in the fallback chain (4.2.2) that has a glyph for every code point of the cluster is chosen; default-ignorable code points (joiners, variation selectors) do not count, or a cluster that holds one would leave its font. A cluster whose first code point has Emoji_Presentation, or that contains U+FE0F, tries the emoji face first; a cluster with U+FE0E skips it (UTS #51). A cluster no face covers uses the primary face and draws its `.notdef` glyph.
4. **Shaping.** One `hb_shape` call per maximal run of equal (bidi level, script, face). The whole paragraph is given to `hb_buffer_add_utf8` as context with the run as the item range, so Arabic joining is right across run edges. The direction comes from the level, the script from step 2. The language is `en` for Latin, as today, and unset (`HB_LANGUAGE_INVALID`) for every other script. It is never `hb_language_get_default()`, which reads the machine's locale and would make text differ between machines. Cluster values are UTF-8 byte offsets; the cluster level stays `HB_BUFFER_CLUSTER_LEVEL_MONOTONE_GRAPHEMES`.
5. **Break opportunities.** libunibreak's `set_linebreaks_utf8` marks each byte as must-break, may-break or no-break (UAX #14). `set_graphemebreaks_utf8` and `set_wordbreaks_utf8` give cluster and word boundaries (UAX #29) for carets and word movement.

The result of steps 1 to 5 is a `ShapedParagraph`: levels, runs, glyphs with advances in 26.6 fixed point, clusters, break classes. It does not depend on width.

6. **Line breaking.** Greedy first fit: add clusters until the next break opportunity would pass the width, then break at the last opportunity. Trailing white space hangs: it does not count toward the line's width and never starts a line. With `text_wrap: none` it does not hang: it is part of the line and of its width, as in `shape()`. If one unbreakable stretch is wider than the line, it breaks at grapheme boundaries, with at least one cluster per line. Rune has a total-fit breaker (`crates/rune-justify`); we do not, because justified text is out of scope.
7. **Reordering.** Each line's runs are put in visual order with SheenBidi's line object (rules L1, L2). Glyphs get whole-pixel pen positions, as today (D-51).
8. **Alignment** shifts each line by `start`, `end`, `left`, `right` or `center`; `start` and `end` follow the paragraph's base direction.
9. **Truncation.** `max_lines` caps the line count. With `text_overflow: ellipsis`, the last kept line drops clusters from its logical end until the line plus U+2026 fits. What is left is reordered, and then the ellipsis is put at the end edge of the line: on the right in a left-to-right paragraph, on the left in a right-to-left one. It does not take part in the reordering, so an embedding or override left open before the cut does not move it. CSS `text-overflow` puts it at the same edge, by the direction of the block (css-overflow-4, 4.1); it differs in what it hides, which is the characters next to that edge on the screen and not the logical end. The ellipsis is never cut: in a box narrower than it, the line is as wide as the ellipsis and so wider than the box, and the measure function of 4.1.6 has to clamp the width. If the primary face lacks U+2026, three full stops are used. `text_wrap: none` with a box narrower than the text truncates the single line the same way, unless only white space at its end does not fit: nothing that can be seen is left out then, so there is no ellipsis.

Rune comparison: Rune wrote its own Unicode tables (`crates/rune-unicode`, Unicode 17.0.0), bidi resolver (`crates/rune-text/src/engine/bidi.rs`) and shaper (`crates/rune-font`). We follow the plan instead and use HarfBuzz, SheenBidi and libunibreak, because D-15 already commits us to HarfBuzz and FreeType and writing a shaper is not this project's goal. Rune also offers middle ellipsis (`crates/rune-text/src/measure/middle.rs`); we ship end ellipsis only.

#### 4.1.2 Libraries

| Library | Version to pin | License | Source checked | Use |
| --- | --- | --- | --- | --- |
| HarfBuzz | 15.2.0 (already pinned; latest release, 2026-11-19) | MIT-style "Old MIT" | `deps.lock.json`; NEWS at tag 15.2.0 says Unicode 18.0 data since 14.5.0 | shaping, script lookup |
| SheenBidi | v3.1.0 (2026-12-06) | Apache-2.0 | repository README and release list | UAX #9 levels and line reordering; takes UTF-8 directly |
| libunibreak | 8.0.1 (tag `libunibreak_8_0_1`, 2026-11-16) | zlib | README and `LICENCE` on master | UAX #14 line breaks, UAX #29 grapheme and word breaks |

The README at the tag `libunibreak_8_0_1` says Unicode 17.0. Unverified: which Unicode version SheenBidi v3.1.0 carries. The three libraries may therefore disagree about characters added in Unicode 18.0 (current version, `unicode.org/versions/latest`). M1 records each library's version in `engine/text/README.md`; the effect is limited to those new characters.

Both new libraries are plain C with no dependencies. They are added to `deps.lock.json` and built from `third_party/CMakeLists.txt` the way HarfBuzz is. Apache-2.0 and zlib are compatible with the repository's MIT license (D-37); SheenBidi has a `NOTICE` file at v3.1.0, so its text ships with the binaries (M1).

The emoji properties of step 3 are not exposed by these libraries. M1 adds `tools/unicode/gen-emoji.ts`, which reads `emoji-data.txt` for the pinned Unicode version (recorded in `deps.lock.json` with its hash) and writes `engine/text/src/emoji_data.inc`. The generated file is committed, and a check in the style of `bun run schema:check` fails when it drifts from the data file.

#### 4.1.3 Public API

```cpp
// engine/text/include/scx/text/paragraph.h
namespace scx::text {

enum class Direction : std::uint8_t { kAuto, kLtr, kRtl };
enum class Wrap : std::uint8_t { kWrap, kNone };
enum class Align : std::uint8_t { kStart, kEnd, kLeft, kRight, kCenter };
enum class Overflow : std::uint8_t { kClip, kEllipsis };
enum class Affinity : std::uint8_t { kUpstream, kDownstream };

/** What shaping depends on. Part of the shape cache key. */
struct TextStyle {
  FamilyId family = kDefaultFamily;
  std::int32_t size_units = 0;   // pixel size in 26.6, as TextRef::size_units today
  float weight = 400;
  Direction direction = Direction::kAuto;
};

/** What line breaking depends on. Part of the line cache key. All lengths in device pixels. */
struct LineSpec {
  std::int32_t width_px = kNoWidth;  // kNoWidth: one line per paragraph
  std::int32_t line_height_px = 0;   // 0: ascent + descent of the primary face
  std::uint32_t max_lines = 0;       // 0: no cap
  Wrap wrap = Wrap::kWrap;
  Align align = Align::kStart;
  Overflow overflow = Overflow::kClip;
};

struct Caret { std::uint32_t offset = 0; Affinity affinity = Affinity::kDownstream; };

struct Line {
  std::uint32_t start = 0, end = 0;  // byte range in the text, end after any trailing white space
  std::int32_t x = 0, top = 0, baseline = 0, width = 0;  // pixels, relative to the layout origin
  std::uint32_t first_run = 0, run_count = 0;            // visual order
  bool rtl = false, truncated = false;
};

struct CaretStop { std::uint32_t offset; Affinity affinity; std::int32_t x; };

/** One laid-out text: read-only, owned by the cache, valid until the next begin_frame. */
class Layout {
 public:
  PixelSize size() const;                 // widest line and total height
  PixelRect ink_bounds() const;           // union of glyph rects, for culling and damage
  std::span<const Line> lines() const;
  std::span<const GlyphQuad> glyphs(const Line&) const;
  std::span<const CaretStop> stops(const Line&) const;   // sorted by x, see 4.4.2
  Caret hit(std::int32_t x, std::int32_t y) const;
  PixelRect caret_rect(Caret) const;
  void selection_rects(std::uint32_t from, std::uint32_t to, std::vector<PixelRect>& out) const;
  std::uint32_t line_of(Caret) const;
  bool truncated() const;
};

}  // namespace scx::text

// added to scx::text::FontEngine
const Layout* layout(std::string_view utf8, const TextStyle&, const LineSpec&, LayoutRef* ref);
PixelSize measure(std::string_view utf8, const TextStyle&, const LineSpec&);
```

`engine/text/include/scx/text/segment.h` exposes the boundary functions the edit model needs without a layout: `next_grapheme`, `prev_grapheme`, `next_word`, `prev_word`, `is_grapheme_boundary`, `utf16_length`, `utf16_to_byte`, `byte_to_utf16`.

#### 4.1.4 Units and rounding

Layout runs in device pixels at the frame's scale (`begin_frame(scale)`), as today. Advances stay in 26.6 while a line is filled; a line's width is the ceiling of the sum. Glyph rects are whole pixels (D-51). **A Latin single-line string must produce exactly the glyph quads it produces today**; the Phase 2 goldens are the proof.

#### 4.1.5 Line height

`line_height` in points is rounded to pixels. Unset means ascent plus descent of the primary face, as today. Fallback faces never change a line's height, so a line of Devanagari in an Inter paragraph has the same height on every platform; tall scripts may need an explicit `line_height`. The extra space is split above and below as `text_origin` does today.

#### 4.1.6 How Yoga measures text

`measure_text` in `engine/tree/src/layout.cc` receives `(width, widthMode, height, heightMode)` from Yoga 3.2.1.

| widthMode | Wrap width given to the layout | Width returned |
| --- | --- | --- |
| Undefined | none (one line per paragraph) | widest line |
| AtMost | `floor(width × scale)` pixels | widest line, at most `width` |
| Exactly | `floor(width × scale)` pixels | `width` |

**Rounding.** `floor(width × scale)` alone is a trap: a text that is 101 pixels wide returns 101 / scale points, and 101 / scale × scale can come back as 100.99999, which would wrap its last word. The width in pixels is therefore `floor(width × scale + 1/64)`, in one function that both measure and paint call. Row 3 of M2 checks it at fractional scales.

The height returned is line count times line height, in points. The height mode never changes line breaking in Phase 3 (`max_lines` is the only height cap).

- `text_wrap: none`: the measured size does not depend on the offered width, so `YGNodeSetHasFixedMeasure(true)` stays, as today.
- `text_wrap: wrap`: **`YGNodeSetHasFixedMeasure` is not set.** This is D-67's hard rule. The planted bug `fixed-measure-on-wrap` sets it and must be caught by `tools/e2e/layout-fuzz.test.ts` and by the rule `wrap-fits`.
- The measure function is pure: the same text, style, width and mode give the same answer, whatever was measured before. Yoga's patched exact cache (D-67) depends on it.
- After Yoga finishes, paint asks for the layout at the box's final content width. That is the same line cache entry the last measure call filled.
- A text element is marked dirty for Yoga only when its text or a prop with `layout: true` changes. For a `text_input`, an edit marks the node dirty only when the size measured under the last constraints would change (a single-line field with a set width never does).

#### 4.1.7 Caches and limits

- **Shape cache.** Key: paragraph bytes, `TextStyle`, fonts epoch (bumped when a face joins the chain). Value: `ShapedParagraph`.
- **Line cache.** Key: the paragraph's bytes and `TextStyle` (shared with the shape entry by reference, not copied), fonts epoch, `LineSpec`. Value: `Line` records, the size, ink bounds and visual run order. It does not hold caret stops, which are computed when a caret, a hit test or a selection asks, and it does not hold glyph quads, which are made when a line is painted.
- **A line entry outlives its shape entry.** Measuring a text needs only its line entry; the shape is needed to paint a line or to break it at another width. This is what lets 10,000 cached lines fit. By arithmetic, not measured: 10,000 lines of 50 glyphs at 16 bytes a glyph are 8.0 MB of shapes, already the whole budget, while their line entries are about 1 to 2 MB. Under pressure unused shapes go before line entries that are still current; see the order below.
- **Two more lists (M1).** Whole layouts, keyed by the text, `TextStyle` and `LineSpec`, hold the lines of all paragraphs in place. Glyph quads, keyed by the layout, are made when a line is painted and again when the atlas was emptied. The line cache above holds the paragraphs of texts that have several.
- All are byte-budgeted LRUs under the one 8 MiB default of D-48 (`set_cache_budget` keeps its meaning). The lines of `shape()` share it: either side may use all of it while the other is empty, and each can always have half. An entry used this frame is never evicted during the frame, as today, with one exception: a frame that is more than 64 MiB (`kMaxFrameOverdraftBytes`) over its room drops shapes and paragraph lines it has used, and never a layout.
- **Order of eviction (M1).** First the layouts and line entries that were left behind, a layout with its quads; then unused shapes and quads; then the other unused line entries and layouts; each group oldest first. A layout is left behind when its text gets a layout that was not in use, for another `LineSpec`, in a later frame. Shapes alone first, as this section said before, was wrong: a resize makes a layout for each text and width that nothing asks for again, and those pushed out the live shapes, so from the frame that filled the budget on every text was shaped again in every frame (1,000 labels: from frame 8). Rune drops the layouts a commit replaced before it looks at its byte budget, too (`rune-text/src/layout/cache/maintenance.rs`). A frame that does not ask for a text leaves its layout as it is. The shape used last is never dropped.
- Re-breaking at a new width reuses the shape entry. The rule `relayout-equals-fresh` proves the result is bit-identical to a fresh layout; Rune has the same test (`research/28`).
- D-48's open problem remains for re-breaking: when the width changes every frame and the shapes of the affected paragraphs do not fit the budget, they are shaped again every frame. P1b measures it. If it misses its limit, the owner gets the numbers and the choice of a larger budget.
- Paint walks only the lines that intersect the clip band (binary search on `Line::top`), as Rune does (`research/27`).
- Limits: 1,048,576 bytes laid out per text element; paragraphs longer than 65,536 bytes are shaped in chunks cut at the last break opportunity before the limit; a glyph larger than the atlas is skipped. Section 4.11 has the full list.

### 4.2 Fonts

#### 4.2.1 What is bundled

The **core set** is in the repository under `assets/fonts` and is the same bytes on every platform. Sizes are from the GitHub contents API for `notofonts/notofonts.github.io` (`fonts/<family>/unhinted/ttf`), read 2026-12-31:

| Face | File | Bytes | Covers |
| --- | --- | --- | --- |
| Inter Regular, SemiBold | in repo today | 411,640 + 419,744 | Latin, Greek, Cyrillic |
| Noto Sans Arabic Regular, SemiBold | `NotoSansArabic-*.ttf` | 142,140 + 141,856 | Arabic |
| Noto Sans Hebrew Regular, SemiBold | `NotoSansHebrew-*.ttf` | 16,836 + 16,964 | Hebrew |
| Noto Sans Devanagari Regular, SemiBold | `NotoSansDevanagari-*.ttf` | 184,228 + 183,996 | Devanagari |

The three Noto families add 686,020 bytes. They are under the SIL Open Font License 1.1, like Inter (D-37); each family's `OFL.txt` is committed beside it. The pinned commit and hash of each file go in `deps.lock.json`.

CJK and color emoji are too large to treat the same way. Sizes from the same API:

| Font | Bytes | Source path |
| --- | --- | --- |
| Noto Sans JP Regular (Japanese subset) | 4,533,028 | `notofonts/noto-cjk` `Sans/SubsetOTF/JP` |
| Noto Sans SC Regular (Simplified Chinese subset) | 8,331,336 | `Sans/SubsetOTF/SC` |
| Noto Sans CJK SC Regular (all CJK) | 16,437,364 | `Sans/OTF/SimplifiedChinese` |
| Noto Color Emoji (CBDT bitmaps) | 10,730,124 | `googlefonts/noto-emoji` `2D/fonts/NotoColorEmoji.ttf` |
| Noto Color Emoji (COLR v1 vectors) | 5,038,236 | `2D/fonts/Noto-COLRv1.ttf` |
| Noto Color Emoji (COLR v1, no flags) | 3,038,756 | `2D/fonts/Noto-COLRv1-noflags.ttf` |

A family with one weight in the manifest uses it for every `font_weight`: there is no synthetic bold. The CJK pack lists Regular only; an app that wants a heavier weight adds that file and its size (Bold of the full CJK font is 17,002,248 bytes).

All are OFL 1.1 (noto-emoji README). Who ships these, and when, is owner question Q1. The rest of this section describes the chosen answer: **font packs**.

#### 4.2.2 The fallback chain

A font directory holds a manifest, `fonts.json`, that lists faces in fallback order:

```json
{
  "families": [
    { "family": "sans", "role": "primary",  "files": [{ "file": "Inter-Regular.ttf", "weight": 400 }, { "file": "Inter-SemiBold.ttf", "weight": 600 }] },
    { "family": "Noto Sans Arabic",     "role": "fallback", "lazy": true, "files": [ ... ] },
    { "family": "Noto Sans Hebrew",     "role": "fallback", "lazy": true, "files": [ ... ] },
    { "family": "Noto Sans Devanagari", "role": "fallback", "lazy": true, "files": [ ... ] },
    { "family": "Noto Sans CJK SC",     "role": "fallback", "lazy": true, "pack": "cjk",   "files": [ ... ] },
    { "family": "Noto Color Emoji",     "role": "emoji",    "lazy": true, "pack": "emoji", "files": [ ... ] }
  ]
}
```

- The chain for a text element is: the family named by `font_family` (default `sans`), then every `fallback` family in manifest order, then, on desktop only, the system (4.2.5). The `emoji` family is tried first for emoji clusters (4.1.1 step 3).
- Each family entry carries the Unicode ranges it covers, written by `tools/fonts/gen-manifest.ts` from the files' `cmap` tables, so the engine knows which family a missing character needs without loading it.
- A `pack` is a family whose files an app may leave out. The core set has no pack name and is always present.
- `--font-dir` keeps its meaning; a directory without `fonts.json` behaves as today (Inter only), so nothing in Phase 2 changes.

```cpp
// engine/text/include/scx/text/font_set.h
namespace scx::text {
enum class FontRole : std::uint8_t { kPrimary, kFallback, kEmoji };
struct FontNeed { FamilyId family; std::string_view file; };   // a lazy face the last layout wanted

// added to FontEngine
std::expected<void, std::string> load_manifest(const std::filesystem::path& dir);   // native
std::expected<void, std::string> declare_manifest(std::string_view json);           // WASM: names only
std::expected<void, std::string> add_face(FamilyId, std::span<const std::uint8_t> bytes, float weight);
std::span<const FontNeed> take_needs();      // emptied by the call
std::uint32_t fonts_epoch() const;
}
```

#### 4.2.3 Lazy loading on desktop

A lazy face is opened the first time a layout needs it: the file is memory-mapped and given to `FT_New_Memory_Face`, so a 16 MB CJK file costs address space, not a read at startup. The layout that discovered the need is redone in the same frame, so the user never sees a missing glyph for a font that is on disk. Startup does not touch lazy files.

#### 4.2.4 Lazy loading in the browser

WASM cannot see system fonts, and D-52 says the page fetches fonts as bytes. The page fetches `fonts.json` and the primary family before the first frame, as it fetches Inter today. When a layout needs a lazy family, `scx_font_needs` reports it, `engine/wasm/web/fonts.ts` fetches the files, calls `scx_add_font`, and the fonts epoch bump relays out the affected text. Until the bytes arrive the affected clusters draw the primary face's `.notdef` glyph. If the fetch fails, they stay that way and one warning is logged per family.

Rune instead lets the browser draw fallback text through Canvas 2D (`crates/rune-text-fonts/src/fonts/web_fallback.rs`). We do not follow it: D-10 keeps the browser out of text drawing, and D-15 needs the same glyphs as on desktop.

#### 4.2.5 System fonts, last resort on desktop

When no manifest family covers a cluster, desktop asks the OS which installed font does, loads that file's bytes and rasterizes it with FreeType like any other face. This is the plan's "CoreText for discovery only".

- macOS: `CTFontCreateForString` on the primary font gives the system's fallback for a string; `CTFontCopyAttribute(kCTFontURLAttribute)` gives the file. Rune names faces per script instead (`fallback.rs`: SF Hebrew, SF Arabic, Kohinoor, Thonburi); asking CoreText covers every script without a table.
- Windows: `IDWriteFontFallback::MapCharacters` gives the font; `IDWriteLocalFontFileLoader::GetFilePathFromKey` gives the file. Rune's Windows table names Segoe UI, Arial, Nirmala, Leelawadee.
- Both API uses are unverified against the current Apple and Microsoft pages; the worker reads them before code (section 9).

```cpp
// engine/platform/include/scx/platform/font_discovery.h
namespace scx::platform {
struct SystemFont { std::filesystem::path file; std::uint32_t face_index = 0; std::string family; };
/** The installed font the OS would use for these code points, or nullopt. Never called on the web. */
std::optional<SystemFont> system_font_for(std::span<const char32_t> cluster, float weight);
}
```

Text drawn with a system font is not identical across platforms, and is not in any golden. The tree dump marks such runs `"system": true`, so a test can assert that a scene uses none.

#### 4.2.6 What "identical text everywhere" (D-15) means after Phase 3

For every family in the manifest, the same string gives the same glyphs at the same positions on Windows, macOS and WASM. That is a tested rule (`layout-identical-across-hosts`). Text that falls through to a system font is outside the promise, by definition; an app that wants the promise for CJK or emoji ships the pack.

### 4.3 Color emoji

This section follows the chosen answer to Q2 (COLR v1 through HarfBuzz's raster library). The atlas, instance and reference-renderer parts are the same under the other answer.

#### 4.3.1 Rasterizing

FreeType renders outline glyphs as today. For a glyph of the emoji face, `hb_raster_paint_glyph` and `hb_raster_paint_render` (`src/hb-raster.h` at tag 15.2.0) produce a BGRA32 premultiplied image at the exact pixel size. The library has been in HarfBuzz since 13.0.0 and NEWS for the 15 series says the raster, vector and GPU libraries "are no longer considered experimental"; it renders COLR v0, COLR v1 and SVG glyphs and has a work budget for hostile fonts. It is a separate library (`harfbuzz-raster`), so the build adds its sources.

**Experiment E1 (first task of M5, before any other M5 code).** Build `harfbuzz-raster` from the pinned 15.2.0 sources for Windows, macOS and WASM inside `third_party/CMakeLists.txt`; rasterize 20 emoji from `Noto-COLRv1.ttf` at 16, 32 and 64 px in a headless tool.
- Pass (it builds on all three, the images are non-empty, and the WASM code grows by less than 300 KB brotli): continue with this design.
- Fail on build or size: stop and report to the owner; the fallback is option B of Q2 (CBDT bitmaps through FreeType with libpng and zlib, or decoded with `stb_image` from the pinned stb), which needs its own short design note.
- The sources at 15.2.0 are `hb-raster-image.cc`, `hb-raster-draw.cc`, `hb-raster-paint.cc` and `hb-static.cc` (`src/meson.build`); libpng is an optional dependency there. Unverified until E1: the WASM size, and whether it handles CBDT and sbix.

#### 4.3.2 Atlas

A second shelf atlas, RGBA8, premultiplied, sRGB-encoded (D-31), same side as the R8 atlas. It is created when the first color glyph is rasterized, so an app without emoji pays nothing. It follows the R8 atlas's rules: whole-pixel rects, read with `textureLoad` and no sampler (D-51), reset and retry when full.

#### 4.3.3 Instance

`GlyphInstance` in `schema/instance.json` keeps its layout. One new flag bit, `color`, tells the shader to read the RGBA atlas and to ignore the tint: the output is the texel times opacity times clip coverage. `text_color` does not affect color glyphs.

#### 4.3.4 What it means for the CPU reference renderer

`plans/cpu-reference-renderer-design.md` section 3.10 already says an RGBA atlas read needs a new rule. The rule: for a glyph instance with the `color` flag, the source is the RGBA atlas texel at the same texel-exact mapping as section 3.5, already premultiplied, multiplied by opacity and clip coverage, then blended source-over in the adapter's recorded blend mode. `tools/ref/glyph.ts` (`glyphRefusal`) stops refusing the `color` flag, and the reference's input gains the CPU bytes of the RGBA atlas. As with R8 glyphs, the reference checks the sampling and the blend, not that the emoji was drawn correctly; that is the golden's job.

Planted bugs for the rule: `color-glyph-tinted` (shader multiplies by `text_color`), `color-glyph-unpremultiplied` (upload skips premultiplying), `color-atlas-wrong-page` (shader reads the R8 atlas for a color glyph). This work lands after R4 and R5 are merged; M5 depends on that.

Rune comparison: Rune rasterizes COLR itself (`crates/rune-text-raster/src/raster/colr.rs`) and decodes PNG bitmaps for CBDT and sbix (`bitmap.rs`), using the system emoji font on each platform (`system_fonts.rs`). We differ by using one emoji font everywhere, for D-15.

### 4.4 Selection

#### 4.4.1 Model

A window has at most one selection:

```cpp
// engine/tree/include/scx/tree/selection.h
namespace scx::tree {
struct TextPos { NodeId node = 0; std::uint32_t offset = 0; text::Affinity affinity = text::Affinity::kDownstream; };
struct Selection { TextPos anchor; TextPos focus; bool empty() const; };
}
```

Offsets are UTF-8 byte offsets and always sit on an extended grapheme cluster boundary (rule `caret-on-boundary`). JS sees UTF-16 code unit offsets, because JS strings are UTF-16; the bridge converts (4.8.4).

Which text can be selected:
- a `text_input`, always;
- a `text` with `selectable: 1`;
- several selectable `text` elements together, when they share an ancestor `view` with `selection_scope: 1`. Inside a scope the selection may start in one text and end in another; order is tree order. Without a scope a selection stays inside the element it started in.

Rune has window-wide selection across text (`crates/rune-runtime/src/runtime/selection.rs` and its `drag`, `click`, `select_all` modules). We follow the idea and add the scope, so a sidebar and a document are not selected together.

#### 4.4.2 Caret stops and movement in bidi text

For each line the layout builds a list of **caret stops** sorted by x: for each visual run in visual order, for each cluster in visual order, one stop at each cluster edge, carrying the logical offset and the affinity that names the side. Neighbouring stops with the same x and the same offset are merged. At a boundary between a left-to-right and a right-to-left run, one logical offset has two stops at different x; the affinity tells them apart.

- **Left and Right move visually**: to the previous or next stop in the list, and from the first or last stop of a line to the neighbouring line's last or first stop. Left always moves the caret to the left on screen, in any script, on every platform.
- **Word movement** goes to the next or previous UAX #29 word boundary in logical order that is not white space, in the visual direction of the run the caret is in.
- **Up and Down** keep a remembered x (set by any horizontal movement or click) and hit-test the neighbouring line at that x.
- **Line start and end** go to the first and last stop of the line.
- **Hit testing** (`Layout::hit`) picks the line by y (clamped to the first and last line) and the nearest stop by x.
- One caret is drawn, at the stop the affinity names. No split caret.

Rune also steps through the line's clusters in visual order (`visual_step`, `crates/rune-text/src/layout/cursor/selection.rs`). Whether its edge cases at a direction boundary equal ours was not compared.

#### 4.4.3 Pointer

- Press sets the caret (`anchor = focus = hit`). Shift+press moves only the focus.
- Drag moves the focus; this needs pointer-move events, which M4 adds to the platform layer. While the button is down the window keeps receiving moves outside its bounds (Win32 capture exists; Cocoa `mouseDragged:`).
- Double press selects the word, triple press the paragraph; a drag after either extends by word or paragraph. The double-press interval comes from the OS (`GetDoubleClickTime`, `NSEvent.doubleClickInterval`), 500 ms under script.
- Dragging past the edge of a `text_input` scrolls its content (4.5.6). Auto-scroll of a `ScrollView` is Phase 4.

#### 4.4.4 Painting

Selection rectangles are box instances behind the glyphs, one per line per contiguous visual stretch, in `selection_color` (default `0x3390FF59`). The caret is a box instance 1 logical point wide (rounded to at least 1 pixel) in `caret_color` (default: the text color). Composition underlines are box instances too. No new instance kind, so the CPU reference renderer needs nothing for them.

The caret blinks at 530 ms on, 530 ms off through the run loop's `deadline`. It does not blink while the window is inactive, hidden, or under `--snap` and scripts (always on there, so pictures are stable). A blink damages only the caret's rect.

#### 4.4.5 Copy

Copy takes the selected text. Across elements in a scope, each element boundary becomes one U+000A. Copy from a `text` works without focus on an input: the key binding is handled by the window when the selection is not empty.

### 4.5 Editing

#### 4.5.1 Who owns the text

**C++ owns the text, the selection, the composition and the undo history.** A key press changes them and the next frame shows the result without running any JS; that is what makes typing latency one frame and keeps D-23's rules (4.8.6). Solid is told afterwards, by an event, and may answer with a new value. Rune also keeps the edit state in the engine (`crates/rune-edit/src/`, `TextEdit`).

#### 4.5.2 The edit model (`engine/edit`, `scx-edit`)

A pure library: no tree, no platform, no GPU. It depends on `scx-text` only for `segment.h`.

```cpp
// engine/edit/include/scx/edit/edit_state.h
namespace scx::edit {

struct Clause { std::uint32_t start = 0, end = 0; bool target = false; };   // bytes inside the preedit
struct Range { std::uint32_t anchor = 0, focus = 0; text::Affinity affinity = text::Affinity::kDownstream; };

/** Text the input method is still composing. Never part of text() until committed. */
struct Composition {
  std::string text;
  std::uint32_t at = 0;                      // byte offset in text() where it is shown
  std::uint32_t sel_start = 0, sel_end = 0;  // caret or selection inside the preedit
  std::vector<Clause> clauses;
};

struct ImeEvent {
  enum class Kind : std::uint8_t { kPreedit, kCommit, kCancel };
  Kind kind = Kind::kCommit;
  std::string text;
  std::uint32_t sel_start = 0, sel_end = 0;
  std::vector<Clause> clauses;
  /** Bytes of committed text to replace first, relative to the caret; both 0 for none. */
  std::uint32_t replace_before = 0, replace_after = 0;
};

enum class Command : std::uint8_t {
  kMoveLeft, kMoveRight, kMoveWordLeft, kMoveWordRight, kMoveUp, kMoveDown,
  kMoveLineStart, kMoveLineEnd, kMoveParagraphStart, kMoveParagraphEnd, kMoveDocStart, kMoveDocEnd,
  kSelectLeft, kSelectRight, kSelectWordLeft, kSelectWordRight, kSelectUp, kSelectDown,
  kSelectLineStart, kSelectLineEnd, kSelectParagraphStart, kSelectParagraphEnd,
  kSelectDocStart, kSelectDocEnd, kSelectAll,
  kDeleteBackward, kDeleteForward, kDeleteWordBackward, kDeleteWordForward,
  kDeleteToLineStart, kDeleteToLineEnd, kDeleteToParagraphEnd,
  kInsertNewline, kInsertLineBreak, kInsertTab, kTranspose,
  kCopy, kCut, kPaste, kUndo, kRedo, kCancel,
};

struct Limits {
  std::uint32_t max_bytes = 1u << 20;   // hard cap, 4.11
  std::uint32_t max_utf16 = 0;          // the max_length prop; 0 means none
  bool multiline = false;
  bool read_only = false;
};

/** Layout-dependent movement, implemented by the tree from text::Layout. */
class Navigator {
 public:
  virtual ~Navigator() = default;
  virtual text::Caret visual(text::Caret from, int dx) const = 0;       // dx is -1 or +1
  virtual text::Caret vertical(text::Caret from, int dy, std::int32_t* goal_x) const = 0;
  virtual text::Caret line_edge(text::Caret from, bool end) const = 0;
};

struct Change { bool text = false, selection = false, composition = false; };

class EditState {
 public:
  explicit EditState(Limits limits);
  std::string_view text() const;
  Range selection() const;                           // anchor, focus, affinity: byte offsets
  const Composition* composition() const;            // nullptr when none
  std::uint32_t seq() const;                         // +1 on every change to text() made by the user

  Change run(Command, const Navigator&);             // kCopy, kCut, kPaste need the clipboard: see below
  Change insert(std::string_view utf8);              // typed or pasted text, replaces the selection
  Change ime(const ImeEvent&);
  Change set_selection(std::uint32_t anchor, std::uint32_t focus, text::Affinity);
  Change set_value(std::string_view utf8, std::uint32_t app_seq);   // 4.5.4
  Change finish_composition();                       // blur, click: the shown preedit is committed
  Change cancel_composition();                       // the preedit is dropped
  std::string_view selected_text() const;
  void set_limits(Limits);
};

}  // namespace scx::edit
```

Rules of the model, each a tear rule (5.2):
- `text()` is always valid UTF-8 and at most `max_bytes` long.
- Anchor and focus are grapheme boundaries inside `text()`.
- The composition is never part of `text()` (Rune's invariant, `crates/rune-edit/src/ime.rs`).
- Inserted text is cleaned first: NUL removed; CR LF and CR become LF; in a single-line field every line break becomes one space; text over a limit is cut at a grapheme boundary.
- `max_utf16` counts UTF-16 code units, the unit of HTML's `maxlength`, which Solid developers know. Rune offers both chars and UTF-16 (`budget.rs`, `LengthUnit`).
- Backspace removes one grapheme cluster, except that directly after typing a combining sequence it removes one code point (the usual behaviour for Indic and Arabic marks). Delete removes one cluster.

`kCopy`, `kCut` and `kPaste` are carried out by the tree, which owns the clipboard service: cut is `selected_text()` to the clipboard and `insert("")`; paste is `insert(clipboard text)`.

**Settled by M7.** Where this section was silent, `engine/edit` does what Rune or browsers do:

- **API.** Four things were missing. `insert` takes an `Origin`, typed or pasted, because undo joins only typed text. `set_focused` tells the state of the focus: losing it finishes the composition and ends the undo step, and case 4 of 4.5.4 needs it. `Navigator::is_rtl` gives the direction of the paragraph, which decides which word is on the left and to which end Left collapses a selection (Chromium). `set_limits` returns a `Change`, because `read_only` can cancel a composition. `EditState` can start at a given `seq`.
- **`Change`.** `text` is set for every edit, also when one call commits a preedit and deletes it again. `composition` from any call but `ime` means that the engine ended the composition: call `reset_composition()`.
- **Offsets** in a cluster go to its start, and past the text to its end. When an edit joins what is on its two sides into one cluster, the caret goes after it.
- **Cleaning.** NEL, LS and PS are line breaks too, as they are for the layout, and DEL is a control. Bytes that are not UTF-8 become U+FFFD as in browsers. App values and preedits are cleaned like inserted text, so the value `"a\nb"` in a single-line field is an echo of `"a b"`, also when the text is over a limit that came later. `insert` and `set_value` take a view of the field's own text.
- **Limits.** When nothing of an insert fits, it does nothing and the selection stays. A text over a limit that came later stays and cannot grow. A tighter limit clears the undo history. A field that becomes single-line turns its line breaks into spaces.
- **Backspace.** "Directly after typing" is while the typing step is open. Then it removes one code point of any cluster but emoji, flags, keycaps and variation sequences (the whole Variation_Selector property); the next Backspace takes a whole cluster again. Rune always removes one code point.
- **Edges.** Delete to the line's start takes the break before it when the caret is there already, and delete to the line's or paragraph's end the break after it. At a soft wrap it does nothing.
- **Selection and movement.** Up and Down leave a selection from its near edge, and go to the text's start or end where there is no line. A caret that stays where it is keeps its affinity: an edge of the selection that is the focus, and a value that leaves both letters at the caret alone. Today a word step goes to the start of a word on both systems, because `next_word` of M1 gives starts only. Decided: on macOS, Option+Right and Option+Delete (forward) stop at the end of the word, as Mac apps do. M8 builds it.
- **Single-line.** Up, Down, line breaks and tabs do nothing at all in `run`, also during a composition.
- **Composition.** A caret move, a press, typed or pasted text and every editing command finish it first. Undo, redo and `kCancel` cancel it; undo then also takes a step back, which gives back a selection the preedit had replaced. Offsets of `set_selection` are those of the text before the preedit went in. A full field shows the preedit whole and cuts the commit. An empty preedit ends the composition. `replace_before` and `replace_after` take whole characters and leave the selection alone. One bad clause drops them all (Rune). A preedit keeps 64 KiB.

#### 4.5.3 Undo

Follows Rune (`crates/rune-edit/src/history.rs`): 128 steps and 1 MiB of history per field, the newest step always kept; consecutive typing joins one step, and so do consecutive deletions of the same kind; a pause or a word boundary does not close a step (Rune notes this is what Chromium's editor does). A step closes on: caret movement, a paste or cut, a different kind of edit, a committed composition (one step per commit), blur. Undo restores text and selection. `set_value` from the app that changes the text clears the history, so undo cannot bring back text the app refused.

Typing joins only typing, and a deletion only one of the same command (M7; Rune also joins typing to a deletion). Deleting a selection, transposing and each paste are steps alone. A move that leaves the caret where it is, a stale value and an echo do not close a step. A commit is one step together with the selection its preedit deleted; when the composition is cancelled instead, that deletion stays as a step that undo takes back (Rune's preedit does not delete the selection).

#### 4.5.4 When Solid changes the value

Solid 2's guidance for form inputs is the model (`CHEATSHEET.md`, form inputs): `value={x()}` writes the property each time the binding re-runs and never compares with what is shown; typing is not reverted while the signal does not change; to refuse or transform input the app writes the result back itself; `defaultValue` is the uncontrolled form. `TextInput` behaves the same way.

The writer sends two props together: `value` (the string) and `value_seq` (the `seq` of the last `input` event JS has handled for this node, 0 if none). `seq` counts the user's edits only: typing, paste, cut, undo, redo, a committed composition. A change made by the app does not raise it. Otherwise the app's next write would carry a lower number than the engine's and would be ignored as stale, although no keystroke is waiting. The engine compares with its own state:

| # | Case | Engine state when the op arrives | What the engine does |
| --- | --- | --- | --- |
| 1 | Echo. The user typed "a"; `onInput` set the signal; the binding re-ran and wrote "a". | text equals the value | Nothing. Selection, composition and undo are untouched. |
| 2 | Stale echo. The user typed "ab"; JS has only handled the event for "a" and writes "a". | `value_seq` is lower than the engine's `seq` | Ignores the value. JS will handle the newer event and write again. React Native solves the same race the same way (`mostRecentEventCount`; from memory, unverified). |
| 3 | Transform or refusal. `onInput` got "abc1" and wrote "abc". | `value_seq` equals `seq`, text differs | Replaces the text. The caret is mapped through the difference: common prefix and suffix are found, a caret after the changed part moves by the length difference, a caret inside it goes to its end. Undo history is cleared. `seq` does not change, and no `input` event is sent for an app-made change. |
| 4 | The app sets a value while the field is not focused (a reset, loaded data). | not focused | As case 3, with the caret at the end. |
| 4b | The app writes twice, with no typing in between (load a value, then clear it). | `value_seq` equals `seq` both times | Both are applied, in order. |
| 5 | The app writes during a composition, and the value equals the committed text. | composing, text equals value | Nothing; the composition goes on. This is the normal case, because `input` events fire only when committed text changes. |
| 6 | The app writes during a composition, and the value differs. | composing, `value_seq` equals `seq` | The composition is cancelled (the platform is told, 4.6.1), then case 3. Rune does the same (`Event::Cancel`: "edit under it: dropped"). |
| 7 | The app does not write. `onInput` ran and the signal did not change. | | The typed text stays, as in Solid's DOM renderer. |
| 8 | Uncontrolled: `defaultValue`. | | The writer sends `value` once at creation with `value_seq` 0 and never again. |
| 9 | Two value writes in one batch. | | The last one wins; the rules above apply once, at commit. |
| 10 | A value over `max_length` or over 1 MiB. | | Cut at a grapheme boundary, as typed text is. |
| 11 | The node is removed while focused or composing. | | The composition is cancelled, focus becomes none, no event is sent to the removed node. |
| 12 | Reload on save (D-61's handoff hook). | | For each `text_input`, by node path: any composition is finished first, then text, selection and scroll offset are handed over; undo history is dropped. If the new bundle writes a `value`, the rules above apply with `value_seq` 0, so the app's value wins. This is the hook's first user. |
| 13 | `read_only` turns on while composing. | | The composition is cancelled. |

The known hole in case 2: the app makes its own change (a "clear" button) in the same dispatch in which a newer keystroke is still unhandled. The app's write is ignored once and the later `input` event overwrites the app's signal. JS and the engine run on one thread today (D-23), so the window is one dispatch. It is listed in section 7.

#### 4.5.5 Key bindings

The plan says "from the macOS standard set". The table is data, `engine/edit/src/bindings.inc`, one list per platform:

| Action | macOS | Windows (and the browser on Windows) |
| --- | --- | --- |
| Character left, right | Left, Right | Left, Right |
| Word left, right | Option+Left, Right | Ctrl+Left, Right |
| Line start, end | Cmd+Left, Right; Ctrl+A, Ctrl+E (paragraph) | Home, End |
| Document start, end | Cmd+Up, Down | Ctrl+Home, End |
| Extend selection | Shift with any movement | Shift with any movement |
| Delete word | Option+Backspace, Option+Delete | Ctrl+Backspace, Ctrl+Delete |
| Delete to line start | Cmd+Backspace | none |
| Delete to paragraph end | Ctrl+K | none |
| Transpose | Ctrl+T | none |
| Select all, copy, cut, paste | Cmd+A, C, X, V | Ctrl+A, C, X, V |
| Undo, redo | Cmd+Z, Shift+Cmd+Z | Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z |
| Newline | Return (multi-line) | Enter (multi-line) |

**Settled by M7.** `command_for(key, platform, multiline)` returns the command or none, and compares the modifiers exactly, so AltGr types. Caps Lock makes no difference. Backspace and Delete alone, Shift+Backspace and Shift+Enter (a line break) are rows too. Not bound: Tab, Escape (`kCancel` is for the platform layer), Home and End on macOS, and the older Windows keys Shift+Delete, Ctrl+Insert and Shift+Insert. The key names are those of `schema/keys.json`. The modifiers have no names there; the values are in `bindings.h` and M8 has to use the same.

On macOS the bindings are not looked up in this table when AppKit names the command: `doCommandBySelector:` passes the selector (`moveWordLeft:`, `deleteToEndOfParagraph:` and so on) and the platform layer maps the selector name to a `Command`. That way a user's `DefaultKeyBinding.dict` is honored. Rune's research found that GPUI ignores this (`research/05`). The table above is used on macOS only under script and in the browser. The browser picks the list from `navigator.platform`.

In a single-line field: Enter sends a `submit` event and inserts nothing; Up and Down are not consumed (so a launcher's result list can use them); Tab is never inserted and is delivered as a key event (Phase 4 gives it focus traversal). In a multi-line field: Enter inserts a newline; Up and Down move by line.

#### 4.5.6 `TextInput` layout and scrolling

- Single-line: one line, never wraps. Measured width under an undefined width mode is the wider of the value and the placeholder; height is one line. When the text is wider than the box, an internal horizontal offset keeps the caret visible, and the content is clipped to the content box.
- Multi-line: wraps at the content width; the measured height is the line count, so the field grows unless the app caps its height. With a capped height an internal vertical offset keeps the caret visible.
- The offsets are engine state on the node, not props, and are not readable from JS in Phase 3 (R7).
- The placeholder is drawn in `placeholder_color` when the text and the composition are both empty.
- The composition is drawn at `Composition::at` as if inserted, underlined (1 px; 2 px under the target clause).

### 4.6 IME

#### 4.6.1 One interface for every platform

```cpp
// engine/platform/include/scx/platform/text_input.h
namespace scx::platform {

/** What the OS may ask about at any time. Published by the engine; the platform answers the OS
 *  from this copy and never calls into the tree. */
struct ImeSnapshot {
  bool editable = false;
  std::u16string window;              // text around the selection, at most 1,024 UTF-16 units each side
  std::uint32_t window_start = 0;     // UTF-16 offset of `window` in the whole text
  std::uint32_t text_length = 0;      // whole text, UTF-16 units
  std::uint32_t sel_start = 0, sel_end = 0;      // UTF-16, whole-text offsets
  std::uint32_t marked_start = 0, marked_end = 0;   // equal when nothing is marked
  Rect caret_rect;                    // window logical points; the candidate window goes here
  Rect marked_rect;                   // first line of the marked text
};

class TextInputHost {
 public:
  virtual ~TextInputHost() = default;
  /** Called after any change to focus, text, selection, composition or caret position. */
  virtual void publish(const ImeSnapshot&) = 0;
  /** The engine dropped or finished the composition itself; the OS input method must let go. */
  virtual void reset_composition() = 0;
};

/** The window's host. Never null; a platform without IME returns one that does nothing. */
TextInputHost& text_input_host(Window&);

}  // namespace scx::platform
```

Input comes back as window events (`EventKind::kTextInput`, `kImePreedit`, `kImeCommit`, `kImeCancel`, section 4.7.1) carrying UTF-8 text, a selection and clauses. The tree turns them into `edit::ImeEvent`. Rune's event has the same shape (`Ime::{Preedit, Commit, ...}` and `ImeText` with a 1 KiB window, `crates/rune-edit/src/ime.rs`).

Why a snapshot: `NSTextInputClient` and TSF call the application synchronously on the window's thread and expect an answer. With the render thread of Phase 4 (D-23) the tree may be on another thread. Answering from a published copy works in both worlds, and adds no thread, atomic or lock now (D-58 H): today `publish` is a plain call on the one thread.

Composition lifecycle, in the engine:
- Preedit events replace the composition. The first one deletes the selection (an edit, with an `input` event if text changed).
- Commit inserts the text as one undo step and clears the composition.
- Blur, a press elsewhere in the field, and window deactivation **finish** the composition: the shown preedit is committed. Rune does the same (`Event::Finish`).
- An app value change, undo, `read_only`, and node removal **cancel** it (4.5.4).
- In both cases the engine calls `reset_composition()` so the OS input method closes its candidate window.

#### 4.6.2 macOS: `NSTextInputClient`

`ScxView` (`engine/platform-mac/src/cocoa_window.mm`) adopts `NSTextInputClient`. The protocol's required methods are listed on Apple's page (`developer.apple.com/documentation/appkit/nstextinputclient`): `insertText:replacementRange:`, `setMarkedText:selectedRange:replacementRange:`, `unmarkText`, `selectedRange`, `markedRange`, `hasMarkedText`, `attributedSubstringForProposedRange:actualRange:`, `validAttributesForMarkedText`, `firstRectForCharacterRange:actualRange:`, `characterIndexForPoint:`, plus `doCommandBySelector:`.

- Ranges are UTF-16 and are answered from the snapshot. `firstRectForCharacterRange` returns `marked_rect` or `caret_rect` converted to screen coordinates; `attributedSubstringForProposedRange` returns the part of `window` that overlaps the range and reports the actual range; `characterIndexForPoint` returns `sel_start` (Rune returns 0, `crates/rune-window/src/macos/view.rs`).
- `selectedRange` must always be valid while a field is focused; dictation depends on it (a WezTerm issue traced broken macOS dictation to this, `wezterm/wezterm#7791` citing its #4592).
- Clauses come from the marked string's attributes (`NSMarkedClauseSegment`, underline style), as in Rune (`crates/rune-window/src/macos/view_ime.rs`).
- Key routing follows Rune's rule (`research/05`): `keyDown:` sends the event to `[self inputContext] handleEvent:` first when marked text exists, or when the key is printable without Control or Command and an editable node has focus, or when it is a dead key; otherwise, and when the input context does not handle it, the key goes to the engine as a key event. With an editable focus, unhandled keys go through `interpretKeyEvents:` so `doCommandBySelector:` fires.
- Dead keys (Option+E then E), the press-and-hold accent popup, the emoji picker (Control+Command+Space) and dictation all arrive through `setMarkedText` and `insertText` and need no code of their own. They are on the hand checklist.
- `reset_composition()` calls `[[self inputContext] discardMarkedText]`.
- Reconversion needs nothing beyond `attributedSubstringForProposedRange` and `insertText` with a replacement range, which maps to `ImeEvent::replace_before` and `replace_after`. It is on the hand checklist as optional.

#### 4.6.3 The browser: the one hidden text input

D-10 allows one hidden text input in the platform layer. It is a `<textarea>` created by `engine/wasm/web/text-input.ts`:

- Style: `position: fixed`, 1 px by the line height, `opacity: 0`, no border, `pointer-events: none`, `aria-hidden`, autocorrect and spellcheck off. It is moved to `caret_rect` on every publish, so the browser puts the candidate window at the caret.
- It has DOM focus exactly while an editable node has engine focus. Key events for everything else are heard on `window` (`keydown`, `keyup`), which adds nothing to the DOM.
- It is kept empty: after every commit or cancel its value is cleared. Rune does the same (`crates/rune/src/platform/web/bridge.js`, "resynced to empty after each edit"). The cost: the input method gets no surrounding text, so reconversion and context-aware prediction do not work in the browser.
- Events: `compositionstart`, `compositionupdate` (preedit from `event.data`, caret from `selectionStart`), `compositionend` (commit, or cancel when the data is empty); `beforeinput` with `inputType` `insertText`, `insertFromPaste`, `insertReplacementText`, `deleteContentBackward` and the rest is cancelled with `preventDefault()` outside a composition and turned into the matching engine call, so the browser never edits the textarea itself; `keydown` during a composition (`event.isComposing`) is not forwarded as a key.
- Clipboard: `copy`, `cut` and `paste` events on the document. `paste` reads `clipboardData.getData("text/plain")`; `copy` and `cut` call `clipboardData.setData`. These need no permission prompt. A programmatic write (the launcher's "Return copies the result") uses `navigator.clipboard.writeText`, which needs a user gesture; a refused write settles as `false`. `readText` in the browser may show a permission prompt, so the engine itself never calls it: pasting uses the `paste` event.
- `EditContext` is not used. MDN marks it experimental with limited availability (`developer.mozilla.org/en-US/docs/Web/API/EditContext_API`), and a textarea works in every browser. Rune's research reached the same conclusion and kept it as a later enhancement (`research/05`).

#### 4.6.4 Windows

This section follows the chosen answer to Q3 (TSF). The Windows platform layer implements a TSF text store over the snapshot.

- Setup, once per UI thread: `CoCreateInstance(CLSID_TF_ThreadMgr)`, `ITfThreadMgr::Activate`, `CreateDocumentMgr`, `CreateContext` with the store, `Push`; `AssociateFocus(hwnd, docMgr)` while an editable node has focus and a null document manager otherwise, so input methods are off outside text fields. COM is initialized single-threaded on the window's thread; there is no new thread.
- The store implements `ITextStoreACP2` and `ITfContextOwnerCompositionSink`. Positions are UTF-16 code units. The document it shows to TSF is the committed text with the composition spliced in at its place, because TSF writes composing text into the store. Writes inside a composition become preedit events; `OnEndComposition` becomes a commit of the composed text; `InsertTextAtSelection` with no composition (voice typing, the emoji panel) becomes a commit.
- `GetTextExt` returns `marked_rect` or `caret_rect` in screen coordinates for the candidate window. `GetText` answers from `window` and reports the part it can serve.
- `RequestLock` grants synchronously through `OnLockGranted`. When the engine changes text or selection itself, the store calls `OnTextChange`, `OnSelectionChange` or `OnLayoutChange` on the sink, never during a lock.
- Clause styles come from the display attribute property (`GUID_PROP_ATTRIBUTE`, `ITfDisplayAttributeMgr`). If that part proves costly, M10 may ship with one underline for the whole preedit and say so in its report.
- `reset_composition()` calls `ITfContextOwnerCompositionServices::TerminateComposition`.
- Keys without an input method: `WM_KEYDOWN` and `WM_KEYUP` become key events; `WM_CHAR` (produced by the `TranslateMessage` call that is already there) becomes `kTextInput`. A high surrogate is held until its low surrogate arrives; a lone surrogate becomes U+FFFD. Dead keys need nothing: Windows composes them and sends the result as `WM_CHAR`.
- The setup steps match Microsoft's "Text Stores" page (`learn.microsoft.com/windows/win32/tsf/text-stores`). Still unverified: the names in the other points, which must be read on Microsoft's pages before code.
- **Open: who gives TSF the keys.** The thread manager offers `ITfKeystrokeMgr` with `TestKeyDown` and `KeyDown` (Microsoft's reference), which an application calls from its message loop. Whether we must call it, or the default message path is enough, is not known and decides how `wait_events` changes.

**Experiment E4 (first task of M10b, before any other M10b code).** A throwaway window with a minimal text store: type and convert Japanese with Microsoft IME, type Pinyin, insert an emoji with Win+., dictate with Win+H.
- All four arrive: continue, and record which key path was needed.
- Voice typing alone fails, or the store needs much more than this section describes: stop and take the result to the owner with option B or C of Q3. The reason to prefer TSF is checked only through two bug reports (section 8, Q3).

Rune comparison: Rune uses IMM32 (`ImmGetCompositionStringW` with `GCS_COMPSTR`, `GCS_COMPCLAUSE`, `GCS_RESULTSTR`; `ImmSetCandidateWindow`; reconversion through `WM_IME_REQUEST`, `crates/rune-host/src/platform/ime/windows.rs`).

### 4.7 Keyboard and focus

The smallest part that Phase 4 can extend without replacing.

#### 4.7.1 Platform events

```cpp
// engine/platform/include/scx/platform/window.h, added
enum class EventKind : std::uint8_t {
  /* existing six kinds, then: */
  kPointerMove,       // position while a button is down, and hover later
  kKeyDown, kKeyUp,
  kTextInput,         // committed text from the keyboard with no composition (WM_CHAR, insertText)
  kImePreedit, kImeCommit, kImeCancel,
  kCommand,           // an edit command the OS named (doCommandBySelector)
  kFocusGained, kFocusLost,   // the window became or stopped being the key window
  kShortcut,          // a global shortcut fired (4.9.1)
};

enum Mods : std::uint8_t { kShift = 1, kCtrl = 2, kAlt = 4, kMeta = 8 };   // Meta is Command or Windows

struct KeyInfo {
  std::uint32_t key = 0;     // a Unicode scalar, or kNamedKeyBase + a named key (schema/keys.json)
  std::uint16_t code = 0;    // physical key: USB HID usage id, page 0x07; 0 when unknown
  std::uint8_t mods = 0;
  bool repeat = false;
};

struct Event {
  /* existing fields, then: */
  KeyInfo key;
  std::string text;                          // UTF-8, for text and IME events
  std::uint32_t sel_start = 0, sel_end = 0;  // bytes inside `text`, for preedit
  std::vector<ImeClause> clauses;
  std::uint32_t command = 0;                 // an edit::Command value, for kCommand
  std::uint32_t shortcut = 0;                // the id given at registration
};
```

`schema/keys.json` is new and generated like the other schema files: the named keys (Enter, Tab, Backspace, Delete, Escape, the arrows, Home, End, PageUp, PageDown, Insert, F1 to F24, the modifier keys) with the DOM `KeyboardEvent.key` string for each, and the HID usage to DOM `code` string table. `key` for a letter is the character the key produces with Shift applied and no other modifier, as the DOM does. Rune's key type also carries a logical key and modifiers (`crates/rune-core/src/keys.rs`).

Mapping: Win32 virtual keys and scan codes (`MapVirtualKeyW`), Cocoa `keyCode` and `charactersIgnoringModifiers`, DOM `key` and `code`. Each platform has a table file; the tables are tested by the posted-key cases of M4.

**AltGr.** On Windows, AltGr arrives as Ctrl+Alt. German, Polish and many other layouts type `@`, `€`, `{` or `ą` with it. A key down whose Ctrl and Alt come from AltGr is reported without either modifier, runs no binding, and its character arrives as text. Rune tracks AltGr the same way (`crates/rune-el/src/input/physical_input.rs`). Alt combinations arrive as `WM_SYSKEYDOWN` and are read there too; Alt+F4 and, unless an app took it, Alt+Space stay with Windows.

#### 4.7.2 Focus

- A document has at most one focused node. Focusable: every `text_input` (a read-only one too), and any `view` with `focusable: 1`.
- Focus changes when: a focusable node (or a descendant of one, nearest ancestor wins) is pressed; a press lands on nothing focusable (focus becomes none); the app sends the `focus` or `blur` command; the focused node is removed (focus becomes none).
- `focus` and `blur` events go to the node that gained or lost focus. They do not bubble.
- Window activation is separate. `kFocusLost` keeps the focused node but hides the caret, finishes any composition and stops the blink; `kFocusGained` restores the caret. No `blur` event is sent for a deactivated window in Phase 3.
- Not in Phase 3: Tab order, focus scopes, focus rings, focus-visible. `focusable` and the single-focus rule are what Phase 4 builds them on.

#### 4.7.3 Key routing

For a key down, in order:
1. On macOS and Windows the input method sees it first, as 4.6 describes. A key the input method consumed never reaches step 2.
2. If the focused node is a `text_input`, the binding table (or the OS-named command) is consulted. A bound key runs its command.
3. If the selection is in a selectable `text` and the key is copy or select-all, the window handles it.
4. The key event is written to the event buffer for the focused node if it listens, then for each ancestor that listens, nearest first (bubbling). With no focused node, delivery starts at the root's first element child (the app's top view), if it listens.

Steps 2 and 4 both happen for the same key: JS always hears the key, including keys the field consumed, and cannot prevent the field's default. Engine-to-JS calls are never synchronous (D-12), so there is no `preventDefault`. An app that needs to stop a key before the field sees it has no way in Phase 3; Phase 4's key map is where that belongs (section 7). Text and IME events are never delivered to JS as keys.

### 4.8 The bridge

#### 4.8.1 Schema: element type and props

`schema/props.json` gains the element type `text_input` (id 3): "An editable text field. No children; its content is the `value` prop and what the user types. A layout leaf." The `text` doc string changes from "A single line of text" to "Text. Wraps unless `text_wrap` is `none`."

New props. Ids are never reused; 64 is the first free id.

| Id | Name | Kind | On | Layout | Default | Meaning |
| --- | --- | --- | --- | --- | --- | --- |
| 64 | `text_wrap` | enum `wrap`, `none` | text | yes | `wrap` (Q4) | Whether lines break at the box width. |
| 65 | `text_align` | enum `start`, `end`, `left`, `right`, `center` | text, text_input | no | `start` | Line alignment inside the box. |
| 66 | `max_lines` | u32 | text | yes | 0 | Line cap; 0 is none. |
| 67 | `text_overflow` | enum `clip`, `ellipsis` | text | no | `clip` | What a cut line ends with. |
| 68 | `direction` | enum `auto`, `ltr`, `rtl` | text, text_input | yes | `auto` | Base direction of the text. |
| 69 | `font_family` | str | text, text_input | yes | `sans` | A family name from the font manifest. Unknown names use `sans` and warn once. |
| 70 | `selectable` | u32 0 or 1 | text | no | 0 | The user can select and copy this text. |
| 71 | `selection_scope` | u32 0 or 1 | view | no | 0 | Selectable texts below select together. |
| 72 | `selection_color` | color | text, text_input | no | `0x3390FF59` | Selection fill. |
| 73 | `focusable` | u32 0 or 1 | view | no | 0 | A press or the `focus` command focuses this node. |
| 74 | `value` | str | text_input | yes | empty | The app's value (4.5.4). |
| 75 | `value_seq` | u32 | text_input | no | 0 | The edit sequence the app had seen when it wrote `value`. |
| 76 | `placeholder` | str | text_input | yes | empty | Shown while empty. |
| 77 | `placeholder_color` | color | text_input | no | `0x00000080` | |
| 78 | `multiline` | u32 0 or 1 | text_input | yes | 0 | |
| 79 | `max_length` | u32 | text_input | no | 0 | UTF-16 code units; 0 is none. |
| 80 | `read_only` | u32 0 or 1 | text_input | no | 0 | Selectable and focusable, not editable; input methods off. |
| 81 | `caret_color` | color | text_input | no | unset: the text color | |
| 82 | `auto_focus` | u32 0 or 1 | text_input | no | 0 | Takes focus when first laid out, if nothing has focus. |

`text_color`, `font_size`, `font_weight` and `line_height` apply to `text_input` as they do to `text`. A prop on the wrong element type is refused at the app's call site in `props.ts`, like any bad value (D-61 Q5). `schema/shorthands.json` gains nothing in Phase 3.

`text_align` is not a layout prop: a change re-places lines without re-measuring. `value` is one, but the engine marks Yoga dirty only when the measured size changes (4.1.6).

#### 4.8.2 Schema: ops and events

- No new op. `protocolVersion` stays 1: new props, an element type and event kinds are additions the decoder already handles by table. `kEventBufferVersion` stays 1 (the record does not change).
- The `command` op becomes active for `focus` (1), `blur` (2) and `select` (4, two words: start and end in UTF-16 units, clamped; `0, 0xFFFFFFFF` selects all). `scroll_to` (3) stays validated and ignored until Phase 4. This follows D-34's "ignored until its milestone".
- Event kinds `key_down`, `key_up`, `focus`, `blur` become delivered. New kinds take the next free bits of the listen mask: `input` (the committed text changed by the user), `selection_change`, `submit` (Enter in a single-line field), The existing `pointer_move` kind stays undelivered to JS in Phase 3; the engine uses pointer moves itself for drag selection.

Record layout per kind (the record stays kind, node, x, y, time):

| Kind | x word | y word |
| --- | --- | --- |
| `key_down`, `key_up` | `KeyInfo::key` as a u32 | bits 0 to 7 mods, bit 8 repeat, bits 16 to 31 `code` |
| `input` | the node's edit `seq` as a u32 | 0 |
| `selection_change`, `submit`, `focus`, `blur` | 0 | 0 |

For these kinds the x and y words are integers, not float bits; `event_buffer.h` documents it and `EventRecord` gains `std::uint32_t` accessors.

#### 4.8.3 How text reaches JS

Text does not fit in a record, and D-12 allows synchronous reads. An `input` record says "this field changed"; the handler's value comes from a read made at dispatch time. `HostBuffers` gains `text`: a byte buffer owned by the engine that a text read fills. Consecutive `input` records for the same node in one dispatch are delivered as one call with the latest text.

#### 4.8.4 Reads

```ts
// packages/solid/src/host.ts, added to Host
/** The focused node's id, or 0. */
focused(): number;
/** Writes [start, end, direction] to scratch (UTF-16 units; direction 0 none, 1 forward, 2 backward). 1 or 0. */
selection(id: number): number;
/** Writes the caret's rect [x, y, width, height] in window points to scratch. Applies and lays out first. 1 or 0. */
caretRect(id: number): number;
/** Copies the field's text as UTF-8 into buffers().text and its edit seq into scratch[0]. The byte length, or -1. */
inputText(id: number): number;
```

`focused`, `selection` and `caretRect` are the plan's reads. All of them are plain host functions: the V8 fast path was measured in Phase 2 and removed (D-61 M3). `packages/solid/src/utf8.ts` gains a decoder, because bare V8 has no `TextDecoder`.

#### 4.8.5 Solid API

```tsx
// packages/solid/src/events.ts
export type KeyEvent = {
  readonly key: string;     // DOM KeyboardEvent.key value: "a", "Enter", "ArrowLeft"
  readonly code: string;    // DOM KeyboardEvent.code value: "KeyA"; "" when unknown
  readonly shift: boolean; readonly ctrl: boolean; readonly alt: boolean; readonly meta: boolean;
  readonly repeat: boolean;
};
export type KeyHandler = (event: KeyEvent) => void;
export type InputHandler = (value: string) => void;

// packages/solid/src/index.ts
export function focus(node: SceneNode): void;                  // writes COMMAND focus
export function blur(node: SceneNode): void;
export function select(node: SceneNode, start: number, end: number): void;
export function focused(): SceneNode | undefined;
export function selection(node: SceneNode): { start: number; end: number; direction: "none" | "forward" | "backward" } | undefined;
export function caretRect(node: SceneNode): Rect | undefined;
/** Both settle in a microtask on native. The browser's clipboard is asynchronous and may refuse, so both are promises everywhere. */
export const clipboard: { writeText(text: string): Promise<boolean>; readText(): Promise<string | undefined> };

// packages/primitives/src/primitives.tsx
export function Text(props: {
  wrap?: "wrap" | "none"; align?: "start" | "end" | "left" | "right" | "center";
  maxLines?: number; overflow?: "clip" | "ellipsis"; direction?: "auto" | "ltr" | "rtl";
  selectable?: boolean; /* and today's props */
}): JSX.Element;

export function TextInput(props: {
  value?: string;            // written each time the binding re-runs (4.5.4)
  defaultValue?: string;     // written once
  onInput?: (value: string) => void;   // after each user change to the committed text
  onChange?: (value: string) => void;  // on blur or submit, if the text changed since focus
  onSubmit?: (value: string) => void;  // Enter in a single-line field
  onFocus?: () => void; onBlur?: () => void;
  onKeyDown?: KeyHandler; onKeyUp?: KeyHandler;
  onSelectionChange?: (start: number, end: number) => void;
  placeholder?: string; multiline?: boolean; maxLength?: number; readOnly?: boolean; autoFocus?: boolean;
  ref?: (node: SceneNode) => void; style?: Style; key?: string;
}): JSX.Element;
```

`View` gains `focusable`, `selectionScope`, `onKeyDown`, `onKeyUp`, `onFocus`, `onBlur`. Solid 2 rules the implementation must keep: props are read as `props.x` and never destructured; `value` is bound in a render effect whose compute function reads `props.value` and whose apply function writes the two props; no signal is written inside a compute function or a component body; `onChange` keeps "the text at focus" in a plain variable owned by the component, not in a signal.

#### 4.8.6 Threading rules (D-23)

1. **Paint reads only the engine's tree.** Edit state, selection, focus, caret phase and scroll offsets are fields of the engine's nodes and document. Paint never reads JS or the platform.
2. **All app changes go through the change buffer.** `value`, the commands and every prop are ops. JS has no other way to change a field.
3. **User input changes engine state directly, and only in the engine.** Keys, text and IME events are applied where pointer events are applied today, between frames. JS learns through the event buffer.
4. **Reads are snapshots.** `inputText`, `selection`, `caretRect` and `focused` follow the Phase 2 read rule: apply what is committed, lay out, answer.
5. **The OS is answered from `ImeSnapshot`**, never from the tree (4.6.1).
6. The caret blink is an engine timer, sampled by the engine like a live slot.

Nothing here adds a thread, an atomic or a lock (D-58 H).

### 4.9 Engine parts for Scx-launch L1

Engine side only. The launcher's UI, app index and quick answers are the L1 design's (`plans/launcher.md`).

#### 4.9.1 Global shortcut (M11)

```cpp
// engine/platform/include/scx/platform/shortcut.h
namespace scx::platform {
struct Chord { std::uint8_t mods = 0; std::uint16_t code = 0; };    // physical key, as KeyInfo::code
enum class ShortcutError : std::uint8_t { kTaken, kUnsupported, kInvalid };
/** Registers a system-wide shortcut delivered to this window as EventKind::kShortcut with `id`. */
/** kToggleWindow: the engine itself shows and activates the window, or hides it when it is in front,
 *  before any JS runs. kNotify: only the event is sent. */
enum class ShortcutAction : std::uint8_t { kNotify, kToggleWindow };
std::expected<void, ShortcutError> register_shortcut(Window&, std::uint32_t id, Chord, ShortcutAction);
void unregister_shortcut(Window&, std::uint32_t id);
}
```

- Windows: `RegisterHotKey(hwnd, id, mods | MOD_NOREPEAT, vk)`; the window gets `WM_HOTKEY`. Microsoft's page says the call "fails if the keystrokes specified for the hot key have already been registered for another hot key", which becomes `kTaken`.
- macOS: Carbon `RegisterEventHotKey` with an `InstallEventHandler` on the application target. It needs no Accessibility or Input Monitoring permission, while `NSEvent.addGlobalMonitorForEvents` does for keys (Apple's page: "Key-related events may only be monitored if accessibility is enabled") and cannot consume the key.
- Both match Rune (`crates/rune-shell/src/shortcuts/windows.rs` and `macos.rs`).
- The browser returns `kUnsupported`.
- JS: `shortcuts.register(id, chord, { toggleWindow })` and an `onShortcut` handler, exposed as a typed service (D-17) from `engine/runtime`.

**Experiment E2 (in M11, both machines).** Register Alt+Space on Windows and Option+Space on macOS (D-71's defaults).
- Windows: Alt+Space is the system menu shortcut of the focused window. Record whether `RegisterHotKey` succeeds, and whether the menu still opens in Notepad, a terminal and a browser.
- macOS: Option+Space types a non-breaking space. Record whether the hot key consumes it in TextEdit and a terminal.
- If the shortcut registers and the other app does not also react: D-71's defaults stand. If the other app also reacts, or registration fails with a common app running: report to the owner with the list; the L1 design picks a different default.

#### 4.9.2 Hidden borderless window (M11)

```cpp
// engine/platform/include/scx/platform/window.h, added
struct WindowSpec {
  /* existing fields, then: */
  bool decorations = true;     // false: no title bar or frame
  bool taskbar = true;         // false: not in the taskbar or the Dock's window list
  bool always_on_top = false;
  bool panel = false;          // takes the keyboard without activating the app (macOS); on Windows as `taskbar = false`
};
class Window {
  /* existing members, then: */
  virtual void hide() = 0;         // the window stays alive; no frames are drawn while hidden
  virtual void activate() = 0;     // show if hidden, bring to front, take keyboard focus
  virtual bool is_visible() const = 0;
};
```

- Windows: `WS_POPUP` with `WS_EX_TOOLWINDOW` when `taskbar` is false; `hide()` is `ShowWindow(SW_HIDE)`; `activate()` is `ShowWindow(SW_SHOW)` then `SetForegroundWindow`. Microsoft's page lists when a process may set the foreground window; one condition is "the calling process received the last input event". Unverified: that a `WM_HOTKEY` counts as that. E3 checks it.
- macOS: an ordinary window activates with `[NSApp activate]` and `makeKeyAndOrderFront:`. A launcher window (`panel`) is a borderless `NSPanel` with the style `nonactivatingPanel`, which Apple describes as a panel "that does not activate the owning app", and whose `canBecomeKeyWindow` returns YES. It takes the keyboard while the app in front stays active, so hiding it gives the keyboard straight back. Rune's launcher preset is such a panel (`WindowOptions::launcher_panel`, `crates/rune/src/window/spec/options_tests.rs`). `hide()` is `orderOut:`. An app that wants no Dock icon sets the activation policy `Accessory`; that is a setting of the app, not of the window. Unverified: that the panel gets the keyboard in every case (another app in full screen, another Space). E3 checks both.
- Windows: hiding the window must give the keyboard back to the window that had it. `activate()` remembers `GetForegroundWindow()`, and `hide()` returns to it if it still exists and the launcher is still in front. E3 checks it.
- **Added for L1** (`plans/launcher-l1-design.md`, sections 3 and 4.1): `activate()` takes a place (the display with the pointer, and a position on it); `WindowSpec::rounded` asks the OS for rounded corners; `WindowSpec::hide_on_blur` hides the window when it loses the keyboard, done by the engine like `kToggleWindow`. And while the window is hidden, JS still runs for what arrives (service answers, due timers, the shortcut event) without drawing a frame: today JS runs only inside `on_frame`. L1b makes that change to the loop; M11 builds on it.
- **No CPU while hidden.** The loop already draws on demand and sleeps in `wait_events`. While hidden: `invalidate()` is remembered but no frame is drawn, the caret blink timer is stopped, and `deadline()` returns none unless an app timer is due. One frame is drawn on `activate()` before the window is shown, so the user never sees a stale picture; this reuses the hidden-until-first-frame path that exists.
- Check: `tools/e2e/wake.test.ts` gains a hidden case that measures process CPU time over 10 seconds hidden. Limit: under 10 ms of CPU time on both machines (P8).
- Rune plans show and hide transitions without stealing focus in `crates/rune-window/src/win32/show_plan.rs`; we need only the two transitions above.

#### 4.9.3 Letters typed right after the shortcut (M11)

Two gaps can lose letters. The engine closes the one it owns.

1. **Inside the app** (ours): the window is active but JS has not run or the frame is not drawn. Because C++ owns the text, key and text events that arrive after activation are applied to the focused `text_input` at once, before any JS and before the first frame. Focus survives `hide()`, so the search field is still focused when the window comes back; `auto_focus` covers the first show.
2. **Before the window is active** (the OS): letters typed between the shortcut and activation go to the app that was in front. With `ShortcutAction::kToggleWindow` the engine calls `activate()` itself as soon as the shortcut arrives, and the app's handler runs after. If the app's JS had to call it, every letter typed until then would be lost.
   This pulls against drawing a fresh frame before showing the window (4.9.2). E3 measures both orders, and M11 keeps the one that loses no letters; if that shows an old picture for a frame, the last picture is cleared when the window hides.

**Experiment E3 (in M11, both machines).** A tool sends the shortcut and then 10 letters with 0, 5, 10 and 20 ms between events (`SendInput` on Windows, `CGEventPost` on macOS), 50 times each, and counts letters that reached the field. Zero lost at 10 ms and above: done. Any lost: the result goes to the L1 design, which owns the limit (`plans/launcher.md`); a known remedy is to keep the window shown but off screen, which trades against "no CPU while hidden".

#### 4.9.4 Clipboard (M6)

```cpp
// engine/platform/include/scx/platform/clipboard.h
namespace scx::platform {
/** Plain text only. Both return false or nullopt when the OS refuses. Main thread only. */
bool clipboard_write(std::string_view utf8);
std::optional<std::string> clipboard_read();   // invalid UTF-16 becomes U+FFFD; at most 1 MiB, 4.11
}
```

Windows: `OpenClipboard`, `CF_UNICODETEXT`. macOS: `NSPasteboard.generalPasteboard`, `NSPasteboardTypeString`. Browser: 4.6.3. Under script and in tests the clipboard is an in-memory fake, so a test run never touches the user's clipboard. Rune keeps clipboard codecs in a separate crate (`crates/rune-transfer`); we need plain text only. M6 lands the service because copy needs it; the JS `clipboard.writeText` that L1's "Return copies the result" uses lands with it.

### 4.10 Performance limits

Method for every row (D-58 A, D-59, D-68): release build, `--bench-clock warm`, the Windows PC and the Mac, nothing else heavy running, at most 8 cores for the build. A comparison is A/B against the Phase 2 end build (`93c37be`), runs interleaved, three runs a side, medians and spread reported with p50, p95 and worst frame. Numbers are measured by M12 on the final code, and by each milestone for the rows it can move. A limit marked "proposed" is confirmed or changed by the owner after M12's numbers; a limit is never raised to make a result pass.

| # | What | Scene and how it is measured | Limit |
| --- | --- | --- | --- |
| P1 | 10,000 lines of cached text | New scene `text-lab --scene lines10k`: a column of 10,000 `Text` elements, each one distinct line of 40 to 60 Latin characters, `text_wrap: none`. Measure the layout phase of a frame in which every text is dirty and the shape cache is warm, 200 frames. Also report the miss count and the bytes of both levels. No line may be shaped again during the 200 frames; if any is, the split of 4.1.7 does not work and the number is not a cached one. | p95 under 4 ms (the plan's number) |
| P1b | Re-wrap at a new width | `text-lab --scene wrap10k`: paragraphs that break into 10,000 lines in total; the container width changes every frame. Layout phase. | Proposed: p95 under 8.3 ms. Set after M2 measures. |
| P2 | Typing latency | `text-lab --scene editor` (a 2,000-character multi-line field). A script types 200 keys, one per frame. The trace records the key event's time and the present of the frame that shows it. | Every key is in the next presented frame; `work` p95 of a typing frame under 2 ms (D-59's gate) |
| P3 | First layout of uncached text | 1,000 distinct lines of 60 characters, cold caches, for Latin, Arabic, Devanagari and CJK. | Reported, no limit: it sets the expectation for opening a long view. |
| P4 | Memory | Live memory of `hello` and `stress-daw` after 60 seconds, against Phase 2 (Windows 97.2 MB live for stress; Mac 91.3 MB above bare Metal). Text caches stay inside D-48's 8 MiB. The RGBA atlas (4 MiB at side 1,024, plus its CPU copy) exists only after the first color glyph. | No growth beyond run-to-run noise in scenes without new features; proposed: `text-lab` under Phase 2 `hello` plus 24 MB |
| P5 | WASM payload | Brotli size of the code, measured by the existing payload check, per milestone. Phase 2: about 731 KB. | Under 3 MB (existing). Proposed working limit: 1.2 MB. |
| P6 | WASM fonts | The fonts line of `hello` (160,952 bytes brotli today). Fallback families are lazy, so it must not change. Report the brotli size of each lazy family. | `hello` unchanged |
| P7 | No regression of Phase 2 | `stress-daw` `work` p95 against Phase 2 (Windows 0.752 and 0.608 ms; Mac 0.256 and 0.198 ms), startup (Windows about 140 ms; Mac 74 to 77 ms), and the 2 ms `work` gates. | Not worse than the base by more than run-to-run noise |
| P8 | Hidden window | Process CPU time over 10 seconds hidden (4.9.2). | Under 10 ms |
| P9 | Wake to first frame | Time from `kShortcut` to the present of the first frame after `activate()`. | Reported; the L1 design sets the limit (`plans/launcher.md`) |

The likeliest regression is P7 through 4.1.6: if `text_wrap` defaults to `wrap` (Q4), no text in `stress-daw` is fixed-measure any more and Yoga calls the measure function more often. M2 measures this first and reports before merging. The measure function's cost for a text that fits is one line cache lookup.

Hot structs (`Line`, `CaretStop`, the shaped glyph record) get `static_assert` on their size (D-58). Per-frame buffers (libunibreak's break array, the HarfBuzz buffer) are reused, not allocated per paragraph. The SheenBidi line object cannot be: its API allocates one for every line (M1).

### 4.11 Security and robustness

Text reaches the engine from three places: the app (ops), the user's keyboard and input method, and the clipboard. The clipboard is untrusted.

| Input | Risk | Rule |
| --- | --- | --- |
| Invalid UTF-8 in an op | Out-of-bounds decode | Already refused by the decoder (`bad_utf8`). Unchanged. |
| Invalid UTF-16 from the OS (lone surrogates in `WM_CHAR`, the clipboard, `NSString`) | Invalid UTF-8 inside the engine | Converted at the platform boundary; a lone surrogate becomes U+FFFD. The edit model replaces invalid UTF-8 with U+FFFD itself, in every build (M7), so it needs no assertion. |
| A very long string | Unbounded main-thread work | At most 1,048,576 bytes per text element are laid out; the rest is not shown, the tree dump says `"text_truncated": true`, and one warning is logged. A valid batch is never refused for length. A field refuses typed or pasted text beyond 1 MiB. Clipboard reads stop at 1 MiB. |
| A very long paragraph with no line break | One huge shaping call | Shaped in chunks of at most 65,536 bytes cut at a break opportunity (4.1.7). |
| Extreme combining sequences ("Zalgo") | Huge clusters, ink far outside the line | Clusters are whatever UAX #29 says; there is no cap on marks. Culling and damage use the layout's ink bounds, not the line box. Backspace removes the whole cluster in one step. |
| Many distinct glyphs (CJK, emoji) in one frame | Atlas fills, reset loop | The existing reset-and-retry is bounded to one retry per frame; a frame that still does not fit draws what fits and logs once. M12 measures a 3,000-distinct-glyph CJK frame. |
| Bidi control characters, zero-width characters | Display spoofing | Kept and laid out as Unicode says. The engine does not filter text; an app that shows untrusted text decides. Stated in the `Text` docs. |
| NUL and control characters in pasted text | Truncation in OS calls, odd rendering | NUL is removed on insert; other C0 controls except tab and line feed are removed on insert; line breaks become spaces in a single-line field. |
| A hostile font | Parser bugs | Fonts come from the app's own manifest and from the OS, not from users. HarfBuzz's draw and paint work budgets stay at their defaults. No font is ever loaded from text content. |
| An input method or OS query with out-of-range offsets | Out-of-bounds read | Every range from the OS is clamped to the snapshot; UTF-16 offsets that split a surrogate pair are moved to the pair's start. |
| A flood of key or IME events | Event buffer fills | Unchanged rule: a full buffer drops the record and counts it. Engine state is still correct, because the edit is applied in the engine; only JS's notification is lost. For `input` the next record carries the latest text, so JS catches up. |
| Programmatic `select` or `value_seq` with wild numbers | Out-of-range | Clamped; never refused. |

All limits are constants in one header, `engine/text/include/scx/text/limits.h`, each with a test.

## 5. Testing

End-to-end tests and generated tests carry Phase 3. Every milestone writes its failure list before its code (D-18): the numbered rows in section 6 are those lists. Each is committed as the header comment of the test file the milestone names, each row ending in its `[case-name]` or `[rule:name]`, and the file is added to `LISTS` in `tools/e2e/failure-list.test.ts`, which fails when a row has no test or a test has no row. Old tests stay (D-65).

### 5.1 The tools

- **`text-lab`** (`examples/text-lab`, a Solid app, and the scenes it carries): the golden set, the editor scene, the benchmark scenes. It runs on `scx-app`, headless and in the browser.
- **Layout dump.** `--tree` gains, per text element: lines (byte range, x, width, top), runs (face name, level, system flag), and a hash of the glyph ids and positions. This is what "identical everywhere" is checked with, without a GPU.
- **`scx-layout-fuzz`** (D-67) gains the wrapping measure function of 4.1.6 in place of its stand-in.

### 5.2 What tear generates and checks

Generators (`tools/tear/gen/`): the text classes grow to cover every script of the golden set, mixed-direction strings, emoji sequences (ZWJ, skin tones, flags, keycaps, variation selectors), combining stacks, long words with no break, strings of only white space, hard breaks in every form, and widths from 0 to wider than the text. A second generator produces edit sessions: commands, typed text, pastes, pointer presses and drags, IME events, app value writes and focus changes, in random order.

| Rule | States | Proven by planted bug |
| --- | --- | --- |
| `wrap-fits` | No line is wider than the wrap width, unless it holds a single cluster. | `wrap-off-by-one-cluster`, `fixed-measure-on-wrap` |
| `wrap-covers` | The lines' byte ranges cover the laid-out text exactly once, in order. | `line-drops-trailing-cluster` |
| `width-monotone` | A wider box never gives more lines. | `line-cache-ignores-width` |
| `relayout-equals-fresh` | Re-breaking a cached shape at a new width equals a fresh layout, bit for bit. | `rebreak-keeps-old-align`, `ref-keeps-old-style` |
| `measure-is-pure` | The same text, style, width and mode give the same size in any call order. | `measure-reads-last-width` |
| `mandatory-breaks-hold` | Every hard break starts a new line. | `linebreak-ignores-mandatory` |
| `bidi-levels-match-reference` | Visual order equals the order from the UAX #9 conformance data (`BidiCharacterTest.txt`, pinned) for generated cases drawn from it. | `bidi-skips-l2`, `bidi-orders-paragraph` |
| `layout-identical-across-hosts` | The layout dump hash of each corpus string equals the committed hash, on Windows, macOS and WASM. | `wasm-advance-rounds-down` |
| `caret-on-boundary` | Every caret the engine returns is a grapheme boundary. | `caret-mid-cluster` |
| `hit-roundtrip` | Hit-testing the centre of a caret's rect returns that caret. | `hit-ignores-rtl` |
| `move-inverse` | Right then Left returns to the same stop; stops within a line never go backwards in x. | `visual-move-is-logical` |
| `selection-rects-cover` | The rects of the full range equal the lines' boxes; rects of disjoint ranges do not overlap. | `selection-rect-skips-run` |
| `edit-matches-model` | After any session, text and selection equal a TypeScript reference model (`tools/tear/models/edit.tear.ts`). | `delete-forward-off-by-one`, `paste-keeps-newline-single-line` |
| `undo-redo-roundtrip` | Undoing every step gives the starting text; redoing gives the final text. | `undo-merges-across-paste` |
| `text-always-valid` | The field's text is valid UTF-8 and within its limits after every step. | `max-length-counts-bytes` |
| `composition-never-in-text` | No preedit byte is in the text or in an `input` event before a commit. | `ime-preedit-leaks` |
| `value-echo-is-noop` | Writing the current text changes nothing, including selection, composition and undo. | `echo-resets-caret` |
| `stale-value-ignored` | A value with an older `value_seq` changes nothing. | `value-stale-applied` |
| `app-write-lands` | When JS has handled every `input` event, the app's write is what the field shows, however many writes came before it. | `app-write-raises-seq` |
| `one-focus` | At most one node is focused, it is alive, attached and focusable. | `focus-stays-on-removed-node` |
| `keys-reach-the-focused` | A key's records go to the focused node and its listening ancestors, nearest first, and to no other node. | `key-to-first-listener` |
| `offsets-are-utf16` | Every offset JS reads or writes round-trips through the engine for strings with astral characters. | `selection-offset-as-bytes` |

`backends-agree`, `edits-equal-fresh`, `retained-equals-full`, `clip-holds` and `reload-leaves-nothing` run unchanged over the larger text classes and the new element type; a new part of `reload-leaves-nothing` checks case 12 of 4.5.4. Planted bugs follow D-62: compiled only in debug and asan presets, chosen by `SCX_PLANT_BUG=<name>`, each must fail its rule and, where an older hand-written test exists, that test too.

### 5.3 Scripting keys and IME without a real IME

New script steps, written in the existing step syntax of `ScriptMachine` (the worker matches the parser's conventions; the fields are):

| Step | Fields | Effect |
| --- | --- | --- |
| `key` | `key`, optional `mods`, `action` (`press`, `down`, `up`), `repeat` | The platform-neutral key event, through the same function real keys call. |
| `type` | `text` | For each grapheme cluster: a `kTextInput` event, with key down and up around it for ASCII. |
| `ime` | `kind` (`preedit`, `commit`, `cancel`), `text`, `sel`, `clauses` | The matching IME window event. |
| `clipboard` | `set` text, or `expect` text | The in-memory clipboard. |
| `window` | `hide`, `activate`, `deactivate` | The window calls and events of 4.7 and 4.9. |
| `shortcut` | `id` | A `kShortcut` event. |
| `pointer` (extended) | `move`, `drag` from and to, `clicks` 2 or 3 | Drag and multi-press. |
| `assert` (extended) | `focus`, `selection`, `value`, `composition`, `caret` (rect), `lines` (count), `clipboard` | Read from the engine, as today's asserts are. |

Two sequences are fixed fixtures and are the plan's exit criterion: **Japanese** (preedit "n", "に", "にh", "にほ", "にほn", "にほん"; conversion preedit "日本" with one target clause; commit "日本") and **Pinyin** (preedit "n", "ni", "ni h", "ni ha", "ni hao"; commit "你好"). Each asserts the composition and the tree dump after every step and the text after the commit, and each has variants: cancel in the middle, blur in the middle (finished), an app value write in the middle (cancelled), a second composition straight after.

On native, the `ime` step enters at the window-event level, so it covers everything from the tree inward and nothing of `NSTextInputClient` or TSF. In the browser the same fixtures are also run a second way: the test drives Helium over raw CDP (D-49) with `Input.imeSetComposition` and `Input.insertText` (both listed, as experimental, in the protocol's Input domain, `chromedevtools.github.io/devtools-protocol/tot/Input`), which sends real composition events to the hidden textarea. That covers the browser's platform layer too. `Input.dispatchKeyEvent` does the same for keys.

For native keys, as Phase 2 did for clicks: a posted `WM_KEYDOWN` and `WM_CHAR` on Windows and a `CGEvent` key on macOS must give the same tree as the scripted `key` step.

### 5.4 What must be checked by hand with a real input method

Scripts cannot prove the OS layers. The checklist is a table in the Phase 3 report, filled in on each machine for native and for Helium:

| Check | macOS | Windows |
| --- | --- | --- |
| Japanese: type, convert, pick another candidate, commit; the candidate window sits at the caret and follows it across a line wrap | Japanese (Romaji) | Microsoft IME |
| Chinese Pinyin: type, pick by number, commit | Pinyin (Simplified) | Microsoft Pinyin |
| Korean: syllables compose and re-compose while typing | 2-Set Korean | Microsoft Korean |
| Dead keys | Option+E then E; press-and-hold accent popup | US-International: ' then e |
| Emoji picker inserts at the caret | Control+Command+Space | Win+. |
| Dictation or voice typing inserts at the caret | Dictation | Win+H |
| Blur, a click elsewhere in the field, and a window switch during a composition commit it and close the candidate window | yes | yes |
| An app value change during a composition cancels it cleanly | yes | yes |
| Reconversion of committed text (optional) | Kana key or menu | Convert key |
| A user key binding is honored | `DefaultKeyBinding.dict` entry | not applicable |
| Second monitor with a different scale: the candidate window is at the caret | yes | yes |

### 5.5 The golden set

`examples/text-lab` scenes, each a golden under D-57 and D-64 (per-adapter cap from `tools/ref/caps.json`, never written from a software adapter), at scale 1 and 2:

| Scene | Content |
| --- | --- |
| `latin` | Paragraph wrapped at three widths; left, center, right; ellipsis; `max_lines` 2; both weights |
| `arabic` | A joined paragraph, right-aligned by `auto`; a word broken across lines keeps its joining forms |
| `hebrew` | A paragraph with numbers and punctuation |
| `devanagari` | Conjuncts and reordered vowel signs, wrapped |
| `cjk` | Japanese and Chinese paragraphs that break between ideographs, with closing punctuation kept off line starts (needs the `cjk` pack) |
| `emoji` | Single emoji, skin tones, a ZWJ family, a flag, a keycap, text presentation with U+FE0E, emoji inside Latin (needs the `emoji` pack) |
| `mixed-bidi` | English with Arabic and Hebrew phrases and numbers, wrapped inside the embedded run; a selection across a direction change; a caret at a direction boundary |
| `input` | A focused field with a selection, one with a caret, one with a composition and clause underlines, a placeholder, a multi-line field |

Goldens show that pictures do not change. They do not show that shaping is right, so each script also has a **shaping check** that needs no picture: for a fixed list of strings the test compares the engine's glyph ids and clusters with a committed expectation produced once by `hb-shape` on the same font file and reviewed by eye against the rendered scene.

### 5.6 The CPU reference renderer

- Color glyphs: the one new rule and its three planted bugs (4.3.4).
- Everything else new in Phase 3 (selection, caret, underline, placeholder, wrapped lines) is made of existing R8 glyph and box instances, so `picture-equals-reference` covers it once R4 is merged.
- The reference still does not check which glyph is drawn or where the baseline is (section 4 of its design). The layout dump rules and the shaping check above cover that side.
- Order: M5 needs R4 and R5 on master. If they are not, M5 lands with its goldens and the color rule follows as soon as they are, recorded in `plans/handoff.md`.

## 6. Milestones

Each milestone merges alone with CI green (fast-forward, D-70), runs `bun run lint:changed` before each commit, and is timed on the PC before merge and on the Mac at the milestone (D-68). Each starts by committing its failure list (section 5) and nothing else. "API" names the section that gives the public API as code; a milestone adds no public name that is not there.

Order and parallel work:

| Milestone | Needs | Can run in parallel with | Shared files that forbid parallel work |
| --- | --- | --- | --- |
| M0 Schema | Phase 2 | nothing (it is short and everything waits for it) | `schema/*` |
| M1 Paragraph layout | M0 | M4 | none with M4 |
| M2 Wrapping in the tree | M1 | M3, M4, M7 | none (M3 stays inside `engine/text` font files and `engine/platform*`; M2 inside `engine/tree`, `packages`) |
| M3 Fonts | M1 | M2, M4, M7 | `third_party`, `deps.lock.json` with M5 |
| M4 Keyboard and focus | M0 | M1, M2, M3, M7 | `engine/platform*` with M10, M11 |
| M5 Color emoji | M3; R4 and R5 of the reference renderer on master | M6, M7, M8 | `schema/instance.json`, `engine/gpu` |
| M6 Selection and clipboard | M2, M4 | M5, M7 | `engine/tree/src/paint.cc` with M8 |
| M7 Edit model | M1 | M2 to M6 | none (new directory `engine/edit`) |
| M8 TextInput | M6, M7 | M5 | |
| M9 IME: engine, script, browser | M8 | M5, M11 | |
| M10 IME: macOS and Windows | M9 | the two platforms with each other | `engine/platform-win`, `engine/platform-mac` with M11 |
| M11 Launcher engine parts | M4; its E3 needs M8 | M5, M9 | as M10 |
| M12 Performance, golden set, report | all | nothing | |

**Order of work.** Scx-launch L1 needs M0, M1, M2, M4, M6, M7, M8 and M11, and no input method or color emoji. So those come first, L1 is built on them, and M3, M5, M9 and M10 follow or run beside it where the table allows. L1 then uses typing in Latin script only until M10, which is a known limit of its first step and not of the phase.

### M0. Schema for Phase 3

**Goal.** Every schema addition of Phase 3 lands at once, accepted and ignored by the engine, so later milestones never edit the same schema files. This is D-34's rule for `COMMAND` applied to the rest.

**Files.** `schema/props.json` (type 3, props 64 to 82, enums), `schema/ops.json` (event kinds `input`, `selection_change`, `submit`), new `schema/keys.json`, `tools/schema/*` generators, `schema/generated/*`, `packages/solid/src/props.ts` range checks, `engine/tree` decoder tables and dump.

**API.** Section 4.8.1 and 4.8.2; `schema/keys.json` as 4.7.1.

| # | Failure | Check |
| --- | --- | --- |
| 1 | A new prop id collides with or reuses an old one. | `[schema-ids-unique]` in `tools/e2e/schema.test.ts`: ids strictly increase from 64 and none below 64 changed. |
| 2 | A Phase 2 bundle built before M0 stops working. | `[old-bundle-still-runs]`: the committed Phase 2 `hello` bundle runs and gives its golden tree. |
| 3 | A new prop on the wrong element type is accepted. | `[prop-wrong-type]`: `value` on a `view` is refused at the call site with the node and prop named. |
| 4 | A new prop changes a picture before its milestone. | `[ignored-props-paint-nothing]`: every Phase 2 golden with all new props set to non-default values is byte-identical. |
| 5 | `text_input` is created and crashes layout or paint. | `[text-input-inert]`: it lays out as an empty leaf and paints nothing. |
| 6 | Native and WASM decode the additions differently. | `[rule:backends-agree]` over the generator extended with the new props. |
| 7 | The generated files drift from the JSON. | `bun run schema:check` (existing). |

**Checks.** `bun run schema:check`, `bun run typecheck`, tear suites, all E2E.
**Exit.** The seven rows pass; no golden changed.
**Must not change.** `protocolVersion`, `kEventBufferVersion`, any existing id, any Phase 2 picture or tree dump.

### M1. Paragraph layout in `engine/text`

**Goal.** `FontEngine::layout` and `measure` (4.1) for the fonts loaded today, with the two-level cache, behind a headless tool. The tree does not use it yet.

**Files.** `engine/text/include/scx/text/{paragraph.h,segment.h,limits.h}`, `engine/text/src/{paragraph.cc,itemize.cc,bidi.cc,line_break.cc,layout_cache.h,segment.cc,emoji_data.inc}`, `engine/text/src/font_engine.cc` (wrapper only), `third_party/CMakeLists.txt`, `deps.lock.json`, `tools/unicode/gen-emoji.ts`, new `engine/text-lab-cli` (prints the layout dump as JSON for a string, style and width), `tools/e2e/text-layout.test.ts`, `tools/tear/props/text-layout.prop.test.ts`.

**API.** Section 4.1.3.

| # | Failure | Check |
| --- | --- | --- |
| 1 | A Latin line shapes differently from Phase 2. | `[latin-unchanged]`: glyph quads of 200 corpus lines equal the Phase 2 `shape()` output; all Phase 2 goldens unchanged. |
| 2 | A line is wider than the width. | `[rule:wrap-fits]` |
| 3 | Text is lost or repeated at a line break. | `[rule:wrap-covers]` |
| 4 | A hard break is ignored, or CR LF gives two lines. | `[rule:mandatory-breaks-hold]`, `[crlf-is-one-break]` |
| 5 | A long word overflows instead of breaking. | `[long-word-breaks-at-clusters]` |
| 6 | Trailing spaces start a line or push a word down. | `[trailing-space-hangs]` |
| 7 | Bidi visual order is wrong. | `[rule:bidi-levels-match-reference]` |
| 8 | Arabic loses joining at a run or line edge. | `[arabic-joins-across-runs]`: glyph ids against the shaping expectation. |
| 9 | A cluster is split between two faces. | `[cluster-one-face]`: a base letter with a mark the primary face lacks moves whole. |
| 10 | Re-break from cache differs from fresh. | `[rule:relayout-equals-fresh]` |
| 11 | The cache returns a layout for another width or style. | `[rule:width-monotone]`, `[rule:measure-is-pure]` |
| 12 | The ellipsis line is wider than the box, or cuts a cluster. | `[ellipsis-fits]`, `[rule:caret-on-boundary]` |
| 13 | `max_lines` 1 with wrap, zero width, empty text, only spaces, only a newline. | `[degenerate-inputs]`: defined sizes, no crash, under asan. |
| 14 | Text over 1 MiB or a 200 KB unbroken paragraph stalls or overflows. | `[text-cap]`, `[paragraph-chunks]` |
| 15 | WASM lays out differently from native. | `[rule:layout-identical-across-hosts]` |
| 16 | An entry in use is evicted mid-frame. | `[cache-keeps-used]` (extends `tools/e2e/text-cache.test.ts`) |

**Checks.** The rows above; asan and debug presets; WASM payload size reported (P5).
**Exit.** All rows pass on Windows, macOS and WASM; the libraries' Unicode versions and licenses are recorded in `engine/text/README.md`.
**Must not change.** `shape()`, `cached()`, `TextRef`, the R8 atlas, every Phase 2 golden, the 8 MiB default budget.

### M2. Wrapping text in the tree and in Solid

**Goal.** `Text` wraps, aligns, truncates and takes a direction, on native and WASM, from Solid.

**Files.** `engine/tree/src/{layout.cc,paint.cc,dump.cc}`, `engine/tree/include/scx/tree/builder.h`, `engine/layout-fuzz/*`, `packages/solid/src/jsx-types.ts`, `packages/primitives/src/primitives.tsx`, `examples/text-lab` (first scenes), `tools/e2e/{text-wrap.test.ts,layout-fuzz.test.ts,goldens.test.ts}`, `tools/tear/plants/plants.ts`.

**API.** Sections 4.1.6, 4.8.1 (props 64 to 69), 4.8.5 (`Text`).

| # | Failure | Check |
| --- | --- | --- |
| 1 | Wrapping text is marked fixed-measure. | `[fixed-measure-on-wrap]`: the planted bug fails `layout-fuzz.test.ts` and `rule:wrap-fits`. |
| 2 | The measure function is not pure and Yoga's exact cache returns a stale size. | `[rule:measure-is-pure]`, `scx-layout-fuzz` with wrapping modes at 100,000 cases. |
| 3 | Measure and paint disagree on line breaks (rounding between points and pixels). | `[measure-paint-agree]`: at scales 1, 1.25, 1.5, 2 the dump's lines equal a direct layout at the box's width. |
| 4 | A Phase 2 picture changes because the default wraps (Q4). | `[phase2-goldens-hold]`: every Phase 2 golden byte-identical; any exception is listed in the report with the reason. |
| 5 | Changing `text_align` re-measures. | `[align-does-not-relayout]`: the trace shows no Yoga pass. |
| 6 | Lines outside the clip are painted, or a visible line is culled. | `[rule:clip-holds]`, `[lines-culled]`: instance count of a 10,000-line text in a 300-point clip. |
| 7 | Ink outside the line box (tall marks) is not damaged or is culled. | `[ink-bounds-damage]` with `SCX_DAMAGE_CHECK`. |
| 8 | Incremental paint differs from full paint after a width change. | `[rule:retained-equals-full]` |
| 9 | The C++ builder and Solid give different trees. | `[rule:backends-agree-cpp]` |
| 10 | Text in a row with `flex_shrink` 0 does not wrap at the parent's width. | `[wraps-at-parent-width]` |
| 11 | `stress-daw` slows down. | P7 measured before merge, numbers in the PR. |

**Checks.** Rows; `bun run test:tear`, `test:tear:plant`, `test:props`; P1b measured and its limit proposed.
**Exit.** Rows pass; `latin` golden scenes committed from a hardware adapter.
**Must not change.** Layout of anything that is not text; `YGDirectionLTR`; point scale factor 0; D-34's rule that a text element takes only text children.

### M3. Fonts: manifest, core set, lazy loading, system fallback

**Goal.** The fallback chain of 4.2 on all three targets; Arabic, Hebrew and Devanagari render from bundled fonts; the `cjk` pack renders when present.

**Files.** `assets/fonts/*` (three Noto families, licenses, `fonts.json`), `tools/fonts/gen-manifest.ts`, `engine/text/include/scx/text/font_set.h`, `engine/text/src/font_set.cc`, `engine/platform/include/scx/platform/font_discovery.h`, `engine/platform-win/src/font_discovery.cc`, `engine/platform-mac/src/font_discovery.mm`, `engine/wasm/src/exports_wasm.cc` (`scx_font_needs`, `scx_declare_fonts`), `engine/wasm/web/fonts.ts`, `packages/cli` (bundle copies the font directory), `deps.lock.json`, `tools/e2e/fonts.test.ts`.

**API.** Sections 4.2.2 and 4.2.5.

| # | Failure | Check |
| --- | --- | --- |
| 1 | A directory without `fonts.json` stops working. | `[no-manifest-is-phase2]` |
| 2 | A lazy file is read at startup. | `[lazy-not-opened]`: file-open trace of `hello` lists only Inter; startup measured (P7). |
| 3 | A missing glyph shows for a font that is on disk. | `[lazy-same-frame]`: the first frame with Arabic has no `.notdef`. |
| 4 | The browser never asks for the font, or asks every frame. | `[web-font-once]`: one fetch per family; the text re-lays out when it arrives. |
| 5 | A failed fetch leaves the app stuck or logging every frame. | `[web-font-404]`: `.notdef` stays, one warning. |
| 6 | The manifest names a missing or corrupt file. | `[manifest-bad-file]`: a clear error at load on native; other families still work. |
| 7 | Fallback order differs by platform. | `[rule:layout-identical-across-hosts]` over the three new scripts. |
| 8 | An absent pack breaks layout. | `[pack-absent]`: CJK text falls to the system font on desktop and to `.notdef` on WASM; the dump says which. |
| 9 | System discovery returns a font FreeType cannot open, or none. | `[system-font-unusable]`: falls through to `.notdef`, no crash. |
| 10 | A system font leaks into a golden. | `[goldens-no-system-font]`: every golden scene's dump has no `"system": true`. |
| 11 | A font arriving invalidates nothing, or everything every frame. | `[epoch-relayout-once]` |

**Checks.** Rows; P6 (the `hello` fonts line unchanged); memory with the CJK pack mapped (P4).
**Exit.** Rows pass; `arabic`, `hebrew`, `devanagari` and `cjk` goldens and shaping checks committed.
**Must not change.** Inter's files; the `--font-dir` and `--bold-font` flags; `scx_add_font`.

### M4. Keyboard and focus

**Goal.** Keys reach the engine on Windows, macOS and the browser; one node has focus; JS hears keys, focus and blur. No text entry yet.

**Files.** `engine/platform/include/scx/platform/window.h` (all event kinds of 4.7.1, declared now so later milestones only fill them), `engine/platform-win/src/{win32_window.cc,keys_win.cc}`, `engine/platform-mac/src/{cocoa_window.mm,keys_mac.mm}`, `engine/wasm/web/keyboard.ts`, `engine/wasm/src/exports_wasm.cc` (`scx_key`), `engine/tree/include/scx/tree/focus.h`, `engine/tree/src/{focus.cc,key_router.cc}`, `engine/scx/src/` script machine (`key`, pointer `move`), `packages/solid/src/{events.ts,host.ts,index.ts}`, `engine/js-host` (`focused` read), `tools/e2e/keys.test.ts`, `tools/tear/models/input.tear.ts`.

**API.** Sections 4.7.1, 4.8.2 (key records), 4.8.4 (`focused`), 4.8.5 (`KeyEvent`, `focus`, `blur`).

```cpp
// engine/tree/include/scx/tree/focus.h
namespace scx::tree {
class Focus {
 public:
  NodeId focused() const;
  /** False when the node is not alive, attached and focusable. Queues blur and focus records. */
  bool set(Document&, NodeId, EventBuffer&);
  void clear(Document&, EventBuffer&);
  void on_removed(NodeId);            // no record for the removed node
  bool window_active() const;
  void set_window_active(bool);
};
}
```

| # | Failure | Check |
| --- | --- | --- |
| 1 | Two nodes are focused, or a removed node stays focused. | `[rule:one-focus]` |
| 2 | Keys go to the wrong node or skip an ancestor. | `[rule:keys-reach-the-focused]` |
| 3 | Key repeat is lost or not flagged. | `[key-repeat]` |
| 4 | A modifier sticks after the window loses focus. | `[mods-reset-on-deactivate]` |
| 5 | The scripted key and a real key take different paths. | `[posted-key-equals-scripted]`: posted `WM_KEYDOWN` on Windows, `CGEvent` on macOS, CDP `Input.dispatchKeyEvent` in Helium. |
| 6 | A key maps to different `key` or `code` strings per platform. | `[key-table-agrees]`: one table of 60 keys, three hosts. |
| 7 | A handler removes the focused node during dispatch. | `[handler-removes-focused]` |
| 8 | `focus` on a node that is not focusable, detached or destroyed. | `[focus-command-invalid]`: ignored, no record. |
| 9 | Focus and blur records arrive in the wrong order. | `[blur-before-focus]` |
| 10 | The event buffer fills with repeats. | `[key-flood]`: drops counted, focus state right. |
| 10b | AltGr runs a Ctrl binding, or its character is lost. | `[altgr-types]`: posted AltGr+Q on a German layout types `@` and selects, copies or quits nothing. |
| 10c | Alt+F4 stops working because the engine takes system keys. | `[system-keys-pass]` |
| 11 | Cmd+Q does nothing on macOS (the README notes no menu). | `[quit-key]`: Cmd+Q asks to close, as the close button does. |
| 12 | Browser shortcuts (reload, devtools) are swallowed. | `[browser-keys-pass]`: `preventDefault` only for keys the engine consumed. |

**Checks.** Rows.
**Exit.** Rows pass on three hosts.
**Must not change.** Pointer press behaviour and the `press` event; the event record size; the Phase 2 events tests.

### M5. Color emoji

**Goal.** Emoji render in color from the `emoji` pack, identically on every target, and the reference renderer checks them.

**Files.** `third_party/CMakeLists.txt`, `deps.lock.json`, `engine/text/src/{color_raster.cc,atlas.h}`, `schema/instance.json`, `engine/gpu` shader and atlas upload, `engine/tree/src/paint.cc` (flag only), `tools/ref/{glyph.ts,scene.ts,render.ts}`, `tools/tear/plants/plants.ts`, `assets/fonts/fonts.json`, `tools/e2e/emoji.test.ts`.

**API.** Section 4.3. First task: experiment E1.

**From M1.** `NotoColrEmojiGlyf-Regular.subset.ttf` is not detected as a color font, and other COLR, SVG and sbix fonts are. The cause is not known.

| # | Failure | Check |
| --- | --- | --- |
| 1 | The raster library does not build for a target or bloats WASM. | E1 |
| 2 | A color glyph is tinted by `text_color`. | `[color-glyph-tinted]` plant fails `picture-equals-reference`. |
| 3 | Colors are premultiplied twice or not at all. | `[color-glyph-unpremultiplied]` plant; a half-transparent emoji over a colored box in the golden. |
| 4 | The shader reads the wrong atlas. | `[color-atlas-wrong-page]` plant. |
| 5 | A ZWJ sequence, flag or keycap splits into parts. | `[emoji-sequences-one-glyph]`: glyph counts from the dump. |
| 6 | U+FE0E and U+FE0F are ignored. | `[emoji-presentation]` |
| 7 | An emoji inside Latin moves the baseline or line height. | `[emoji-keeps-line]` |
| 8 | The RGBA atlas is created for apps without emoji. | `[color-atlas-lazy]`: memory of `hello` unchanged (P4). |
| 9 | The RGBA atlas fills. | `[color-atlas-reset]`: 2,000 distinct emoji at 32 px draw correctly after one reset. |
| 10 | Opacity and clip do not apply to color glyphs. | `[rule:clip-holds]`, `[rule:invisible-changes-nothing]` over scenes with emoji. |
| 11 | A hostile color glyph exhausts the work budget. | `[color-glyph-budget]`: `hb_raster_paint_render` returns null; the glyph is skipped. |

**Checks.** Rows; P4, P5.
**Exit.** Rows pass; `emoji` golden committed; the reference rule merged, or its delay recorded in `plans/handoff.md`.
**Must not change.** The R8 path, `GlyphInstance`'s size and field offsets, every existing golden.

### M6. Selection and clipboard

**Goal.** The user can select text in a selectable `Text`, across a scope, by pointer and keyboard, and copy it.

**Files.** `engine/tree/include/scx/tree/selection.h`, `engine/tree/src/{selection.cc,paint.cc,pointer_router.cc}`, `engine/platform/include/scx/platform/clipboard.h`, `engine/platform-win/src/clipboard.cc`, `engine/platform-mac/src/clipboard.mm`, `engine/wasm/web/clipboard.ts`, `engine/js-host` (`selection`, `caretRect` reads; clipboard service), `packages/solid/src/{index.ts,host.ts}`, script machine (`clipboard`, drag, `clicks`), `tools/e2e/selection.test.ts`.

**API.** Sections 4.4.1, 4.8.4, 4.8.5, 4.9.4.

**From M1, not in its API yet.** The start and end of the word around an offset, for a double click (`next_word` gives word starts only); a mark for a selected empty line (`selection_rects` gives none for it); the line height on `Line`.

| # | Failure | Check |
| --- | --- | --- |
| 1 | A caret lands inside a cluster (emoji, conjunct, combining mark). | `[rule:caret-on-boundary]` |
| 2 | A click picks the wrong side in right-to-left text. | `[rule:hit-roundtrip]` |
| 3 | Left and Right are not inverse, or skip a stop at a direction boundary. | `[rule:move-inverse]` |
| 4 | Selection rects miss or double a run in mixed text. | `[rule:selection-rects-cover]` |
| 5 | Double press selects the wrong word in CJK or with punctuation. | `[word-select]` table of 30 strings. |
| 6 | A drag leaves its scope, or selects across elements with no scope. | `[scope-holds]` |
| 7 | Copy across elements joins wrongly. | `[copy-across-nodes]` |
| 8 | Offsets given to JS are bytes. | `[rule:offsets-are-utf16]` |
| 9 | A node in the selection is removed or its text changes. | `[selection-survives-edit]`: the selection is clamped or cleared, never dangling. |
| 10 | The test run writes the user's clipboard. | `[clipboard-is-fake-under-script]` |
| 11 | Clipboard text with lone surrogates or 50 MB. | `[clipboard-hostile]` |
| 12 | The selection paints above glyphs or outside the clip. | `[selection-under-glyphs]`, `[rule:clip-holds]` |
| 13 | Selecting marks layout dirty. | `[selection-no-relayout]` |

**Checks.** Rows; real clipboard round trip once per platform by hand (write in the app, paste in a native editor, and back).
**Exit.** Rows pass; `mixed-bidi` golden with a selection committed.
**Must not change.** `press` semantics: a press without movement on a `Pressable` still presses.

### M7. The edit model (`scx-edit`)

**Goal.** `engine/edit` as a pure library with its model tests. No UI.

**Files.** `engine/edit/{CMakeLists.txt,README.md}`, `engine/edit/include/scx/edit/{edit_state.h,history.h,bindings.h}`, `engine/edit/src/{edit_state.cc,history.cc,bindings.cc,bindings.inc}`, `engine/edit-cli` (a `--drive` host: reads commands on stdin, prints text, selection, composition, `seq`), `tools/tear/models/edit.tear.ts`, `tools/tear/gen/edit-checks.ts`, `tools/e2e/edit.test.ts`.

**API.** Section 4.5.2.

**From M1, not in its API yet.** The direction of a `CaretStop`, for the left and right arrows and a caret in mixed text. A ligature is divided evenly; a font's own caret places inside it are not read.

| # | Failure | Check |
| --- | --- | --- |
| 1 | Any command leaves text or selection different from the reference model. | `[rule:edit-matches-model]` |
| 2 | Undo or redo loses or invents text. | `[rule:undo-redo-roundtrip]` |
| 3 | Typing does not join one undo step, or joins across a paste or caret move. | `[undo-grouping]` table |
| 4 | History passes 128 steps or 1 MiB, or drops the newest step. | `[history-bounds]` |
| 5 | Text becomes invalid UTF-8 or passes a limit. | `[rule:text-always-valid]` |
| 6 | `max_length` counts bytes or scalars. | `[max-length-utf16]` |
| 7 | Preedit enters the text. | `[rule:composition-never-in-text]` |
| 8 | Commit is not one undo step, or cancel leaves the deleted selection deleted without an undo step. | `[composition-undo]` |
| 9 | A value echo moves the caret or clears undo. | `[rule:value-echo-is-noop]` |
| 10 | A stale value is applied. | `[rule:stale-value-ignored]` |
| 10b | The app's second write is ignored because its first one raised `seq`. | `[rule:app-write-lands]` |
| 11 | The caret after a transform is wrong. | `[caret-through-diff]` table: prefix, suffix, middle, full replacement. |
| 12 | Backspace after a combining mark, on an emoji family, on CR LF. | `[backspace-units]` |
| 13 | Single-line insert keeps a newline; NUL survives. | `[insert-cleaning]` |
| 14 | A command on empty text or at an end. | `[edge-commands]` under asan. |

**Checks.** Rows; the model run at seed 1 per commit and by date nightly (D-63).
**Exit.** Rows pass. The library has no dependency on `engine/tree`, `engine/platform` or `engine/gpu` (checked by its `CMakeLists.txt` and a lint rule).
**Must not change.** Nothing outside the new directories and the tear files.

### M8. `TextInput`

**Goal.** A working text field, single-line and multi-line, from Solid, with the value protocol, on three hosts. Committed text only; IME is M9.

**Files.** `engine/tree/src/{text_input.cc,layout.cc,paint.cc,key_router.cc}`, `engine/tree/include/scx/tree/text_input.h`, `engine/js-host` (`inputText`, the `text` buffer), `engine/wasm/src/exports_wasm.cc`, `engine/wasm/web/text-input.ts` (the hidden textarea, typing and paste only), `packages/solid/src/{events.ts,props.ts,utf8.ts,host.ts}`, `packages/primitives/src/primitives.tsx`, `packages/cli` dev reload handoff, script machine (`type`, asserts), `examples/text-lab` editor scene, `tools/e2e/text-input.test.ts`.

**API.** Sections 4.5.4 to 4.5.6, 4.8.3 to 4.8.5.

**From M7: the end of a word on macOS.** Decided: Option+Right, Option+Shift+Right and Option+Delete (forward) stop at the end of a word there, as Mac apps do. This needs `next_word_end` in `engine/text/include/scx/text/segment.h`, and `engine/edit` has to know which of the two a field wants. Windows keeps the start of the next word, and a step back goes to the start of a word on both. In a right-to-left paragraph the step forward is Option+Left. Until M8 both go to the start of the next word (4.5.2).

| # | Failure | Check |
| --- | --- | --- |
| 1 | Typing needs JS to appear. | `[typing-without-js]`: a bundle whose `onInput` throws still shows each letter in the next frame. |
| 2 | An echo resets the caret. | `[controlled-echo]` with the caret in the middle. |
| 3 | A fast burst loses letters to a stale write. | `[burst-stale-echo]`: 50 keys in one frame, controlled field. |
| 4 | A transform (upper-case, digits only) leaves caret or text wrong. | `[controlled-transform]` |
| 5 | The uncontrolled field is overwritten on re-render. | `[default-value-once]` |
| 6 | `onInput` fires for app-made changes, or twice per key. | `[input-event-count]` |
| 7 | `onChange` and `onSubmit` fire wrongly. | `[change-and-submit]` |
| 8 | The caret leaves the visible box. | `[caret-stays-visible]`: single-line horizontal and capped multi-line vertical. |
| 9 | Every key re-runs Yoga in a fixed-size field. | `[edit-no-relayout]` |
| 10 | Text is read as bytes or cut inside a character on the way to JS. | `[rule:offsets-are-utf16]`, `[input-text-astral]` |
| 11 | Memory growth on WASM detaches the `text` buffer. | `[memory-growth]` gains a typed letter after the growth. |
| 12 | Reload on save loses or duplicates the text. | `[reload-keeps-input]`, `rule:reload-leaves-nothing` part `input-handed-over`. |
| 13 | The field is removed while focused. | `[remove-focused-input]` |
| 14 | `read_only` accepts edits; `max_length` is passed by paste. | `[read-only]`, `[max-length-paste]` |
| 15 | The browser edits the textarea itself and text doubles. | `[web-no-double-insert]` through CDP `Input.insertText`. |
| 16 | Paste in the browser asks for permission or fails. | `[web-paste-event]` |
| 17 | Typing a letter takes more than one frame. | P2 |
| 18 | On macOS a word step forward, or the deletion of a word forward, stops at the start of the next word and not at the end of this one; or Windows changes with it. | `[word-end-on-mac]` |

**Checks.** Rows; `bun run test:tear:models`; P2 measured.
**Exit.** Rows pass on three hosts; `input` golden committed.
**Must not change.** `Text`; the `press` event; the op writer's batch rules (D-61).

### M9. IME: engine, script and browser

**Goal.** Composition works end to end through the platform-neutral interface, scripted on native and through real composition events in Helium.

**Files.** `engine/platform/include/scx/platform/text_input.h`, `engine/tree/src/{text_input.cc,ime_snapshot.cc}`, script machine (`ime`), `engine/wasm/web/text-input.ts` (composition), `engine/wasm/src/exports_wasm.cc` (`scx_ime`), `tools/e2e/{ime.test.ts,ime-web.test.ts}`, `tools/e2e/fixtures/ime/{japanese,pinyin}.json`, `tools/tear/models/ime.tear.ts`.

**API.** Section 4.6.1 and 4.6.3.

| # | Failure | Check |
| --- | --- | --- |
| 1 | The Japanese or Pinyin sequence gives the wrong text or tree. | `[ime-japanese]`, `[ime-pinyin]` |
| 2 | Preedit reaches JS or the text. | `[rule:composition-never-in-text]` |
| 3 | Blur or a click mid-composition loses the preedit. | `[ime-blur-finishes]` |
| 4 | An app value write mid-composition corrupts state. | `[ime-value-cancels]`, `[ime-echo-continues]` |
| 5 | The snapshot is stale: wrong caret rect after wrap or scroll. | `[snapshot-follows-caret]`: the published rect equals `caretRect` after every step. |
| 6 | Snapshot offsets are bytes, or split a surrogate. | `[snapshot-utf16]` with astral text before the caret. |
| 7 | A composition starting on a selection keeps the selected text. | `[ime-replaces-selection]` |
| 8 | `reset_composition` is not called and the candidate window stays. | `[reset-called]`: counted by a fake host. |
| 9 | Keys during a composition also reach the field or JS. | `[keys-swallowed-while-composing]` |
| 10 | The browser's textarea keeps old text and the next composition includes it. | `[web-textarea-empty]` |
| 11 | The textarea is not at the caret, so the candidate window is misplaced. | `[web-textarea-at-caret]`: its client rect against `caretRect`. |
| 12 | Any order of IME events, keys, value writes and focus changes breaks an invariant. | `[rule:edit-matches-model]` extended by `ime.tear.ts` |
| 13 | Clause underlines are at the wrong clusters in right-to-left text. | `[clause-underline-bidi]` |

**Checks.** Rows on native (scripted) and in Helium (CDP `Input.imeSetComposition`).
**Exit.** The plan's exit criterion 2.
**Must not change.** M8's behaviour without an IME.

### M10. IME on macOS and Windows

**Goal.** Real input methods work on both desktops. Two parts that share no file: M10a macOS, M10b Windows.

**Files.** M10a: `engine/platform-mac/src/{cocoa_window.mm,text_input_mac.mm}`. M10b: `engine/platform-win/src/{win32_window.cc,text_store_win.cc,text_store_win.h}`. Both: `tools/e2e/ime-native.test.ts`, the hand checklist in `plans/phase-3-report.md`.

**API.** Sections 4.6.2 and 4.6.4. No new public name.

| # | Failure | Check |
| --- | --- | --- |
| 1 | The OS query path and the engine disagree on ranges. | `[os-ranges]`: a test calls the view's `NSTextInputClient` methods directly (macOS) and the store's `GetText`, `GetSelection`, `GetTextExt` directly (Windows) and compares with the snapshot. |
| 2 | `setMarkedText` then `insertText` driven directly gives a different tree from the scripted sequence. | `[os-entry-equals-scripted]` for the Japanese fixture, both platforms (calling the methods, no real IME). |
| 3 | A replacement range (reconversion, press-and-hold accent) replaces the wrong text. | `[replacement-range]` |
| 4 | Input methods stay on outside a text field, or off inside one. | `[ime-only-in-fields]`: the document manager or input context is associated only with an editable focus. |
| 5 | Surrogate pairs through `WM_CHAR` split. | `[wm-char-surrogates]` |
| 6 | A dead key gives two characters or none. | `[dead-key]` by posted events; also by hand. |
| 7 | `doCommandBySelector:` for an unknown selector crashes or beeps. | `[unknown-selector]`: ignored. |
| 8 | The store is called during a lock and re-enters. | `[store-lock]`: sink calls are deferred until the lock ends. |
| 9 | COM or the thread manager is not released at exit. | `[tsf-clean-exit]` under the debug preset. |
| 10 | Anything a script cannot reach. | The hand checklist (5.4), every row filled. |

**Checks.** Rows; the hand checklist on the Mac and on the PC.
**Exit.** Rows pass; checklist stored with any failing row listed as a known problem for the owner.
**Must not change.** Key events for non-text keys from M4; the browser path.

### M11. Launcher engine parts

**Goal.** Section 4.9.1 to 4.9.3 on both desktops, with a small lab app that shows a search field on a global shortcut.

**Files.** `engine/platform/include/scx/platform/{shortcut.h,window.h}`, `engine/platform-win/src/{shortcut.cc,win32_window.cc}`, `engine/platform-mac/src/{shortcut.mm,cocoa_window.mm,window_state.cc}`, `engine/runtime` (the `shortcuts` and window services for JS), `engine/scx/src/` (`WindowedApp` handles `kShortcut`; script steps `window`, `shortcut`), `examples/launch-lab`, `tools/wake-lab`, `tools/e2e/{wake.test.ts,launch.test.ts}`.

**API.** Sections 4.9.1 and 4.9.2. First tasks: experiments E2 and E3.

| # | Failure | Check |
| --- | --- | --- |
| 1 | The shortcut is taken and the app does not learn it. | `[shortcut-taken]`: a second process registering the same chord gets `kTaken`. |
| 2 | The shortcut fires repeatedly while held. | `[shortcut-no-repeat]` |
| 3 | The shortcut stays registered after exit or a crash-free close. | `[shortcut-unregistered]` |
| 4 | The hidden window uses CPU. | `[hidden-no-cpu]` (P8) |
| 5 | A stale frame shows on wake. | `[wake-fresh-frame]`: change state while hidden, wake, the first presented frame has the new state. |
| 6 | Letters typed before JS runs are lost. | `[early-keys-land]`: `shortcut`, then `type` in the same script tick, with a bundle that sleeps 200 ms in its handler. |
| 7 | Focus is lost across hide and show. | `[focus-survives-hide]` |
| 8 | The window does not take the keyboard on wake. | `[wake-takes-focus]` on both machines, real shortcut by posted input; E3. |
| 8b | Hiding the launcher does not give the keyboard back to the app that had it. | `[hide-returns-focus]`: a helper window has the keyboard, wake, hide, then posted letters reach the helper. |
| 8c | The launcher activates its app on macOS, so the front app's menu bar and windows change. | `[panel-keeps-front-app]`: the frontmost application is the same before and after. |
| 9 | The borderless window has a frame, a taskbar entry or a Dock window entry. | `[borderless]`: window style bits read back; by eye once. |
| 10 | `hide()` during a composition or a drag. | `[hide-mid-composition]`: finished, as deactivation is. |
| 11 | The blink timer wakes the hidden app. | `[hidden-no-timers]`: no `deadline` while hidden. |

**Checks.** Rows; E2 and E3 results in the PR and in `plans/launcher.md`'s open items.
**Exit.** Rows pass on both machines; P9 reported.
**Must not change.** Normal decorated windows; `visible = false` then `show()`; `tools/e2e/wake.test.ts` cases that exist.

### M12. Performance check, golden set, Phase 3 report

**Goal.** Prove the exit criteria and write `plans/phase-3-report.md` for the owner.

**Files.** `examples/text-lab` (benchmark scenes), `tools/bench/*`, `tools/e2e/goldens.test.ts`, `plans/phase-3-report.md`, `plans/handoff.md`.

| # | Failure | Check |
| --- | --- | --- |
| 1 | A limit of 4.10 is missed. | P1 to P9, both machines, A/B against `93c37be`. |
| 2 | A golden scene is missing a script or a scale. | `[golden-set-complete]`: the list of 5.5 against the files. |
| 3 | A planted bug of Phase 3 no longer fails its rule. | `bun run test:tear:plant` |
| 4 | A failure list row lost its test. | `tools/e2e/failure-list.test.ts` |
| 5 | A 3,000-glyph CJK frame thrashes the atlas. | `[cjk-atlas]` with the reset count reported. |
| 6 | The hand checklist has an empty row. | Read by the report's author. |

**Exit.** Section 1's nine criteria, each with its evidence path in the report. Limits marked "proposed" are confirmed or changed by the owner there.
**Must not change.** No budget is raised and no baseline replaced to pass.

## 7. Carried risks

1. **TSF is the largest unknown.** Beyond the setup steps, the design's TSF details are unverified, no script can exercise a real text service, and Rune offers no reference because it uses IMM32. If M10b stalls, Q3's option B is the way back, and M9's interface does not change.
2. **HarfBuzz's raster library** is new to this project and declared stable only in the 15 series. E1 guards the build; picture quality against other renderers is judged by eye on the `emoji` golden.
3. **Default wrap and Phase 2 numbers.** Removing fixed-measure from every text may cost layout time in `stress-daw`. M2 measures first. The fallback is Q4's other option.
4. **Three Unicode data sets.** HarfBuzz (18.0), libunibreak and SheenBidi may differ for new characters. Low impact; recorded in M1.
5. **No `preventDefault`.** An app cannot stop the field from handling a key (4.7.3). Phase 4's key map must add a declarative way; the event model here does not block it.
6. **The stale-write hole** in 4.5.4 case 2. One dispatch wide today; Phase 4's render thread widens it, and its design must revisit `value_seq`.
7. **The browser's empty textarea** gives input methods no context: no reconversion, weaker prediction. A sliding window of surrounding text (Rune's research describes one) is a later improvement that needs no interface change, because `ImeSnapshot` already carries the window.
8. **D-48's budget** with many distinct visible paragraphs is still unsolved; P1 reports how close 10,000 lines come.
9. **Visual caret movement** follows the same idea as Rune, but its edge cases are our own rule. The rules `move-inverse` and `hit-roundtrip` check consistency, not that a native speaker finds it natural; the hand checklist should include a right-to-left reader if the owner can arrange one.
10. **Early keys before activation** are the OS's gap. E3 measures it; the engine cannot close it alone.
11. **System font discovery** is untestable in goldens and varies by machine. It is a last resort and is marked in the dump.
12. **Han variants.** With no `lang` prop, Japanese text set in the Simplified Chinese build of the CJK pack shows Chinese glyph forms. An app for Japanese users ships the JP subset first in its manifest.

## 8. Owner questions

Answered on 2026-12-31: option A for all six (D-73). The options are kept here for the reasons. The recommendation is first.

**Q1. Who supplies fonts for CJK and color emoji?**
Arabic, Hebrew and Devanagari cost 0.69 MB together and are bundled. CJK costs 4.5 to 16.4 MB and emoji 3.0 to 10.7 MB.
- A. **Font packs (recommended).** They are optional font files an app adds to its manifest; they load lazily on desktop and are fetched on demand in the browser. Text is identical on every platform when the pack is present. Without the pack, desktop falls back to a system font and the browser shows empty boxes. An app that needs CJK pays the size; others pay nothing. This keeps D-15 for everything an app declares.
- B. **System fonts first on desktop.** Apps stay small and look native, but CJK and emoji differ between Windows and macOS, cannot be golden-tested, and the browser still needs packs. This is what Rune does. It narrows D-15 to bundled scripts.
- C. **Bundle everything always.** Identical everywhere with no setup; every app grows by about 21 MB (CJK 16.4 MB plus emoji 5.0 MB), and the browser downloads it on first need.

**Q2. How are color emoji rasterized?** D-15 says FreeType draws all glyphs, but FreeType cannot draw COLR v1 and needs libpng for bitmap emoji.
- A. **COLR v1 through HarfBuzz's raster library (recommended, if experiment E1 passes).** A 5.0 MB vector font, sharp at every size, no new dependency beyond a library that ships with the HarfBuzz we already pin. It amends D-15 to "FreeType for outline glyphs, HarfBuzz raster for color glyphs".
- B. **CBDT bitmaps through FreeType.** Keeps D-15 to the letter. Adds libpng and zlib (or `stb_image`), a 10.7 MB font, our own downscaling from 136-pixel bitmaps, and blur above that size.
- C. **No color emoji in Phase 3.** Emoji draw as monochrome outlines from Noto Emoji. Smallest work; the plan's golden set still has an "emoji" entry, in one color. Color comes later.

**Q3. Which Windows input API?**
- A. **Text Services Framework (recommended, as the plan says).** Needed for Windows voice typing (Win+H): two open bug reports, `wezterm/wezterm#7791` and `flutter/flutter#182876`, trace missing voice input to having only IMM32. It is the larger and riskier implementation (carried risk 1).
- B. **IMM32.** A few hundred lines, what Rune ships, covers Japanese, Chinese and Korean keyboards. No voice typing; other TSF-only input may not work.
- C. **IMM32 now, TSF in a later phase.** Phase 3 finishes sooner; the Windows IME layer is written twice.

**Q4. Does `Text` wrap by default?**
- A. **Yes (recommended).** It matches the web and React Native, which is what a Solid developer expects, and long strings do not run out of their box. Risk: a measurable layout cost in label-heavy scenes; M2 measures it and reports before merging.
- B. **No, one line unless `wrap` is set.** Today's behaviour, no risk to Phase 2 numbers; every paragraph needs the prop.

**Q5. May D-46 be amended so the wrap width is not part of the shaping key?**
- A. **Yes (recommended).** Two cache levels under the same 8 MiB: shaping keyed without width, line breaking keyed with it. A resize re-breaks without reshaping. Rune measured about 15 times cheaper.
- B. **No, one key including the width, as D-46 says.** Simpler; every width change reshapes every visible paragraph.

**Q6. Where does the V8 inspector go?** D-44 mentions it for Phase 3; the plan puts DevTools attach in Phase 6; this design leaves it out.
- A. **Phase 6, and D-44's wording is corrected (recommended).** Phase 3 is already the largest phase.
- B. **Add it to Phase 3 as its own milestone.** Debugging `TextInput` code in DevTools sooner; more work before Scx-launch L1.

## 9. Unverified claims

Checked facts name their source where they are used. These could not be checked and are marked for the worker of the named milestone to check before code:

1. The Unicode version of SheenBidi v3.1.0 (M1).
2. (Settled in review: SheenBidi ships a `NOTICE` file.)
3. The WASM size of `harfbuzz-raster`, and whether it renders CBDT and sbix (E1, M5).
4. The TSF names in 4.6.4 beyond the setup steps, who gives TSF the keys (E4), and that `InsertTextAtSelection` is how voice typing and the emoji panel deliver text. The need for TSF rests on two third-party bug reports, not on a Microsoft page (M10b).
5. The CoreText and DirectWrite calls named in 4.2.5 (M3).
6. That a `WM_HOTKEY` satisfies `SetForegroundWindow`'s "received the last input event" condition (E3, M11).
7. That a non-activating panel gets the keyboard in full screen and on another Space (E3, M11).
8. Whether Alt+Space and Option+Space can be taken without the front app also reacting (E2, M11).
9. React Native's `mostRecentEventCount` as the precedent for `value_seq`: from memory.
10. Whether Rune's `Text` wraps by default.
11. That Segoe UI Emoji and Apple Color Emoji would be unusable under Q2's option A (they are COLR and sbix by secondary sources only). It matters only under Q1's option B.
12. `documentation/solid-2.0/` files 02 to 05 and `MIGRATION.md` were not read; the `TextInput` rules rest on the cheat sheet and RFC 01.
13. The exact step syntax of `ScriptMachine` was not re-read for this document; 5.3 gives fields, not syntax.
14. All performance numbers for Phase 3 features. Nothing was built or measured for this design, by instruction; every limit marked "proposed" is a guess to be replaced by M12's measurements.

## 10. Settled decisions this design touches

| Decision | How |
| --- | --- |
| D-10 | Used: one hidden `<textarea>`; key listeners on `window`. Unchanged. |
| D-12 | Used: text reaches JS by a synchronous read; no engine-to-JS call is synchronous. Unchanged. |
| D-15 | **Change asked (Q2):** color glyphs by HarfBuzz raster. **Clarified (Q1, 4.2.6):** "identical" covers manifest fonts, not system fallback. |
| D-16, D-17 | Used: `TextInput`; clipboard and shortcuts as typed services. |
| D-18, D-62, D-63, D-65 | Used: failure lists first, planted bugs, tear rules, old tests stay. |
| D-23 | Used and extended by 4.8.6; `ImeSnapshot` is designed for the Phase 4 thread. |
| D-31, D-51 | Used for the RGBA atlas: sRGB-encoded, premultiplied, `textureLoad`, whole-pixel rects. |
| D-34 | Used: new schema parts are accepted and ignored until their milestone (M0); a text element still takes only text children. |
| D-37 | Used: OFL fonts; Apache-2.0 and zlib libraries added. |
| D-44 | **Change asked (Q6):** inspector to Phase 6. |
| D-46, D-48 | **Change asked (Q5):** two cache levels. The 8 MiB budget is unchanged; its open problem is measured, not solved. |
| D-49, D-52 | Used: Helium over CDP for web IME tests; fonts fetched as bytes, now lazily. |
| D-57, D-64 | Used for the golden set; one new reference rule. |
| D-58, D-59 | Used: measurement method, `static_assert`, no new thread, atomic or lock. |
| D-61 | Used: call-site checks for new props; first use of the reload handoff hook. |
| D-67 | Used: its hard rule is a planted bug and a failure-list row in M2. |
| D-68, D-69, D-70 | Used in section 6's preamble. |
| D-71 | Used: 4.9; E2 may send the default shortcut back to the owner. |
| D-72 | This document. |

## 11. Corrections made in review (2026-12-31)

The parent agent read the whole document and compared it with the code, with Rune at `fe9b5cfd` and with the sources it names. Versions, licenses, font sizes, HarfBuzz's raster API and both bug reports of Q3 were confirmed. Changed:

1. `seq` counts only the user's edits. Before, the app's second write in a row would have been ignored (4.5.4, new rule `app-write-lands`).
2. A line entry outlives its shape entry, and caret stops are not cached. Before, the plan's 10,000 cached lines did not fit the 8 MiB budget, by arithmetic (4.1.7, P1).
3. The clipboard API returns promises, because the browser's is asynchronous (4.8.5).
4. The V8 fast path for reads is gone from the design; Phase 2 removed it (4.8.4).
5. The launcher window is a non-activating panel on macOS, the engine itself shows it when the shortcut arrives, and hiding it gives the keyboard back (4.9).
6. AltGr on Windows is text, not Ctrl+Alt (4.7.1).
7. One rounding rule for wrap widths, so a label does not wrap its last word at a fractional scale (4.1.6).
8. The shaping language never comes from the machine's locale, and joiners do not push a cluster into another font (4.1.1).
9. An experiment comes before the Windows text store, because it is not known who must give it the keys (E4, 4.6.4).
10. The order of work puts what Scx-launch L1 needs first (section 6). Thai and similar scripts are named as out of scope (section 1).
