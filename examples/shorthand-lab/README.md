# shorthand-lab

One element per style shorthand (`schema/shorthands.json`, D-61 Q4), written twice: `main.cc` builds them with the C++ builder from the table's own example arguments (`cases.h`, generated), and `app.tsx` writes the same elements as TS styles by hand (`scx-shorthand-lab-solid`). `tools/e2e/shorthands.test.ts` dumps both trees and compares them with ids stripped, so the C++ expansion and the TS expansion are checked against each other with nothing in between.

| Scene | What it holds |
| --- | --- |
| `all` | A page with one child per shorthand, keyed by its name. |
| `size-width` | `size(38, 22)` then `width(50)` on one node: the last write wins, width 50 and height 22. |
| `width-size` | `width(50)` then `size(38, 22)`: width 38 and height 22. |
| `text` | One text for each value of the props that only a text takes (`text_wrap`, `text_align`, `max_lines`, `text_overflow`, `direction`), compared by `tools/e2e/text-wrap.test.ts`. |

```
scx-shorthand-lab [--scene all|size-width|width-size|text] [--tree out.json] [--snap out.png]
scx-shorthand-lab-solid [--scene ...] [--bundle JS]
```

The Solid twin reads the scene from `scxLaunch.scene` (0, 1, 2, 3). After `bun run schema` regenerates `cases.h`, add the shorthand's element to `app.tsx`.
