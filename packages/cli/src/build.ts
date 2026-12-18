import { buildApp } from "../../solid/bundle.ts";

import type { BuiltScript } from "../../solid/bundle.ts";

/** What went wrong in a build, as the text to print: Bun's and Babel's own messages, once. */
export function describeFailure(error: Error | string): string {
  if (error instanceof AggregateError) return error.errors.map((inner) => String(inner)).join("\n");

  return error instanceof Error ? error.message : error;
}

/** The same build as `packages/solid/bundle.ts --app`: the app script that runs after the shared runtime script. */
export async function build(entry: string): Promise<BuiltScript> {
  return buildApp(entry, "app");
}
