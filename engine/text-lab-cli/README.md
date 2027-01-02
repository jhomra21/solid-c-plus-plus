# scx-text-lab-cli

Runs text operations on one `FontEngine` and prints what each gave. It uses the public API only (but for `inside`), with no GPU and no window, natively and under Bun (`build/wasm-release/bin/scx-text-lab-cli.js`). `tools/e2e/text-layout.test.ts` drives it.

```
scx-text-lab-cli --font 400:assets/fonts/Inter-Regular.ttf --ops ops.json
```

- `--font <weight>:<path>`: a face. Repeat it; the order is the order of the fallback chain.
- `--ops <file>`: a JSON array of operations. They run in order on the same engine.
- `--atlas-side <pixels>`: the side of the glyph atlas.
- `--locale <name>`: calls `setlocale` first, to show that no layout reads it.

Each operation prints one line of JSON. A bad command line or list exits with code 2 and prints nothing.

| `op` | Members | Does |
| --- | --- | --- |
| `layout` | `text`, `size_units`, `weight`, `direction`, `width`, `line_height` (need not be whole), `break_size`, `break_width`, `max_lines`, `wrap`, `align`, `overflow`, `name`, `detail` | `FontEngine::layout`, and the quads of every line. `name` keeps the `LayoutRef` for the next call with that name. `allocations` is the calls of `operator new` in `layout` and in `glyphs`. |
| `measure` | the same | `FontEngine::measure` |
| `carets` | as `layout`, `points`, `ranges` | `Layout::stops` of every line as offset, affinity (0 upstream, 1 downstream) and x; `hit` for each x and y of `points`; `selection_rects` for each pair of offsets of `ranges`; and with the default `detail`, `line_of` and `caret_rect` for every offset and affinity |
| `again` | `name`, `detail` | Reads the named layout through the pointer it got earlier in the frame. After the next `frame` or `reset` that is an error. |
| `paint` | `name`, `value` | The quads of line `value` of the named layout, as `again` reads it |
| `shape` | `text`, `size_units`, `weight` | The one-line `FontEngine::shape` |
| `inside` | `text` (one paragraph), `direction` | What the engine resolved before shaping: the base level, the level of each code point, the visual runs, and for each byte the flags 1 (a cluster starts), 2 (a line may start) and 4 (a hanging space) |
| `segment` | `text` | Every function of `segment.h`, at every offset |
| `steps` | `text` | How many word steps and cluster steps go through the text and back, and what they allocate |
| `frame`, `retry`, `reset`, `budget`, `stats` | `value`: the scale of `frame`, the bytes of `budget` | The engine call of that name, then the cache counters |

`detail` is `size`, `lines` or `glyphs` (the default). Sizes are in 26.6 units, so 16 pixels are 1024. A glyph is its rectangle around the pen and then its rectangle in the atlas, which tells glyphs apart: a glyph of a face and size has one place there.