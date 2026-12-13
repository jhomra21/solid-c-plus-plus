import { codeText } from "./code-text.ts";

import type { SourceFile } from "./types.ts";

export type NameUse = { readonly name: string; readonly index: number };

/** Every `std::<name>` in code (comments and strings excluded), for the given names, in document order. */
export function stdUses(file: SourceFile, names: readonly string[]): NameUse[] {
  const pattern = new RegExp(`\\bstd\\s*::\\s*(${names.join("|")})(?![\\p{L}\\p{N}_])`, "gu");

  return [...codeText(file).matchAll(pattern)].map((match) => ({ name: match[1] ?? "", index: match.index }));
}
