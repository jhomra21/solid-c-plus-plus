import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { renderComparison } from "./report.ts";

import type { ResultSet } from "./types.ts";

function load(target: string): ResultSet {
  const path = existsSync(target) && target.endsWith(".json") ? target : join("artifacts", "bench", target, "result.json");

  if (!existsSync(path)) throw new Error(`no result set at ${path}`);

  // SAFETY: result.json is written by run.ts as a ResultSet, schema 1.
  return JSON.parse(readFileSync(path, "utf8")) as ResultSet;
}

/** bun run bench:compare -- <label|result.json>... [--out file.md] */
function main(argv: readonly string[]): number {
  const tokens = argv.filter((token) => token !== "--");
  const outAt = tokens.indexOf("--out");
  const targets = outAt < 0 ? tokens : tokens.slice(0, outAt);

  if (targets.length < 2) throw new Error("usage: bun run bench:compare -- <label> <label>... [--out file.md]");
  const text = renderComparison(targets.map(load));

  console.log(text);

  if (outAt >= 0 && tokens[outAt + 1] !== undefined) writeFileSync(tokens[outAt + 1] ?? "", text);

  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : "compare failed");
  process.exitCode = 1;
}
