import { existsSync } from "node:fs";

import { binary } from "../../e2e/js.ts";
import { fontsOf, rawLab, wasmIsBuilt } from "../../e2e/text-lab.ts";

import type { Carets, Layout, Operation, Stats, Style, Target } from "../../e2e/text-lab.ts";
import type { LineSpec, TextCase, TextStyle } from "../gen/text-spec.ts";

/** Where the text rules run: scx-text-lab-cli, natively and built for WebAssembly. One process for each case, with an engine of its own. */

const NATIVE: readonly Target[] = existsSync(binary("scx-text-lab-cli")) ? ["native"] : [];
const WASM: readonly Target[] = wasmIsBuilt() ? ["wasm"] : [];

/** Every host of this machine. The native one comes first: it is the one with the planted bugs. */
export const TEXT_HOSTS: readonly Target[] = [...NATIVE, ...WASM];

/** Latin, Hebrew, Arabic, more marks, and a color glyph, as 400 to 404 in `TextStyle.weight`. */
function facesOf(target: Target): readonly string[] {
  const fonts = fontsOf(target);

  return [fonts.inter, fonts.tinos, fonts.amiri, fonts.notoBold, fonts.emoji];
}

/** The members of an operation that lays this out. */
export function laid(text: string, style: TextStyle, { width, ...spec }: LineSpec): Style & { readonly text: string } {
  const made = { text, ...style, ...spec };

  return width === null ? made : { ...made, width };
}

export const laidCase = ({ text, style, spec }: TextCase): Style & { readonly text: string } => laid(text, style, spec);

/** Runs the operations in one process of a host, by default the first one there is, and gives the line of JSON of each. */
export async function onHost(operations: readonly Operation[], target: Target | undefined = TEXT_HOSTS[0]): Promise<readonly string[]> {
  if (target === undefined) throw new Error("scx-text-lab-cli is not built, neither natively nor for WebAssembly");

  return await rawLab(operations, { fonts: facesOf(target), target, keep: false });
}

/** One line of the tool, as what the operation that printed it gives (engine/text-lab-cli/README.md). */
export type Answer = Carets & Layout & Stats;

// SAFETY: the tool prints one object for each operation, and a caller reads the members of the operation it asked for.
export const answerOf = (line: string | undefined): Answer => JSON.parse(line ?? "null") as Answer;

export async function answers(operations: readonly Operation[]): Promise<readonly Answer[]> {
  return (await onHost(operations)).map(answerOf);
}
