/**
 * The Phase 3 props the engine accepts and does not act on yet, each with a value that is not its default. The milestone that
 * gives a prop its effect removes it from this list. [ignored-props-paint-nothing] writes every entry on every element type the
 * schema puts it on.
 */
export const IGNORED_PROPS: readonly (readonly [name: string, value: string | number])[] = [
  ["textWrap", "none"],
  ["textAlign", "right"],
  ["maxLines", 1],
  ["textOverflow", "ellipsis"],
  ["direction", "rtl"],
  ["fontFamily", "Missing Serif"],
  ["selectable", 1],
  ["selectionScope", 1],
  ["selectionColor", "#ff0000ff"],
  ["focusable", 1],
  ["value", "typed"],
  ["valueSeq", 3],
  ["placeholder", "hint"],
  ["placeholderColor", "#ff0000ff"],
  ["multiline", 1],
  ["maxLength", 5],
  ["readOnly", 1],
  ["caretColor", "#ff0000ff"],
  ["autoFocus", 1],
];
