import type { Style } from "@scx/solid";

/**
 * A typecheck-only fixture (it is never bundled): the Style type takes the new paint and font props and refuses every element
 * prop. An unused @ts-expect-error fails `bun run typecheck`, so each refusal below is checked.
 */

export const accepted: readonly Style[] = [{ fontFamily: "Mono", selectionColor: "#000000ff", placeholderColor: 255, caretColor: "#ffffff" }];

export const refused: readonly Style[] = [
  // @ts-expect-error an element prop
  { value: "x" },
  // @ts-expect-error an element prop
  { placeholder: "x" },
  // @ts-expect-error an element prop
  { textWrap: "none" },
  // @ts-expect-error an element prop
  { selectable: 1 },
  // @ts-expect-error an element prop
  { focusable: 1 },
  // @ts-expect-error an element prop
  { autoFocus: 1 },
  // @ts-expect-error an element prop
  { key: "a" },
];
