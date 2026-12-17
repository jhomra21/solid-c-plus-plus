# @scx/tokens

The design tokens: the dark and light theme colors hello uses, the accent, and the type scale. The values are Rune's (`crates/rune-core/src/tok.rs`); `schema/tokens.json` holds them and the generator writes both this package (`src/generated.ts`) and the C++ header `engine/core/include/scx/core/tokens.h` (`scx::tok`), so the two cannot drift. `bun run schema:check` fails when either is stale.

```tsx
import * as tok from "@scx/tokens";

<Text style={{ font: tok.type.title, color: tok.theme.dark.text }}>Lights on</Text>;
```

| Export | Value |
| --- | --- |
| `theme.dark`, `theme.light` | `bg`, `text`, `controlOff`, `knob` as `"#rrggbbaa"` |
| `accent.dark`, `accent.light` | Rune's accent 0 (blue) |
| `type.body`, `label`, `section`, `title` | `{ size, weight, lineHeight }`: the value of the `font` shorthand |

In C++: `scx::tok::kDark.bg`, `scx::tok::kAccentDark`, `scx::tok::type::kTitle` (`el().font(scx::tok::type::kTitle)`).

The colors are the 8-bit sRGB values Rune resolves its OKLCH sources to. The dark ones equal what Rune's own `--tree` dump of its hello reports (`tools/e2e/fixtures/rune-hello`); the light ones come from the same conversion (`tools/e2e/tokens.test.ts` redoes it for all ten). Rune's `type_::MONO_CAPTION` is not here: the schema has no font family prop yet. To add a token, edit `schema/tokens.json` and run `bun run schema`.

The package has no dependencies. An app bundle includes the tokens it imports; they are not in the runtime script.
