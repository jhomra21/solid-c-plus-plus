import { type } from "@scx/tokens";

import type { Style } from "@scx/solid";

/**
 * A typecheck-only fixture (it is never bundled): the generated Style type accepts what the table
 * allows and refuses a wrong argument, a typo and a CSS-like value. An unused @ts-expect-error fails
 * `bun run typecheck`, so each refusal below is checked.
 */

export const accepted: readonly Style[] = [
  { size: [38, 22], width: 50 },
  { wFull: true, hFull: false, center: true },
  { gradient: ["#0000ffff"] },
  { gradient: ["#0000ffff", 90, 0.25, 0.75] },
  { align: "flex_end", justify: "space_between", direction: "row" },
  { font: type.title, color: "#eff0f2ff", absolute: [18, 2] },
  { font: type.body },
  { radii: [1, 2, 3, 4], border: [2, 0xff0000ff], shadow: [0, 2, 8, 0, "#000000b3"] },
];

export const refused: readonly Style[] = [
  // @ts-expect-error a pair needs both numbers
  { size: [1] },
  // @ts-expect-error a number, not a string
  { size: [1, "2"] },
  // @ts-expect-error four corners
  { radii: [1, 2, 3] },
  // @ts-expect-error an enum value, not any string
  { align: "middle" },
  // @ts-expect-error a typo
  { sise: [1, 2] },
  // @ts-expect-error a flag is a boolean
  { center: "yes" },
  // @ts-expect-error a text style has all three fields
  { font: { size: 1 } },
  // @ts-expect-error width is a number
  { width: "10px" },
  // @ts-expect-error a gradient needs its color
  { gradient: [] },
];
