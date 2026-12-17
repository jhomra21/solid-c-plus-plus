/**
 * @scx/tokens: the design tokens, one source for both languages. schema/tokens.json generates this
 * package's generated.ts and engine/core/include/scx/core/tokens.h (scx::tok); the values are Rune's.
 * A token is a style fragment: `style={{ font: tok.type.title, color: tok.theme.dark.text }}`.
 */

export { accent, theme, type } from "./generated.ts";
