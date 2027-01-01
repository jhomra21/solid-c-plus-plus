/**
 * `bun run launch:measure`: how long answer() takes in our V8 on the questions of worst-questions.ts, slowest first. A release build of the
 * engine, or SCX_JS_RUN. A measurement, not a test: nothing fails on a slow machine.
 */
import { inV8 } from "./v8-run.ts";

type Row = { readonly name: string; readonly length: number; readonly ms: number; readonly answered: boolean };

// All questions run in one entry into JS, which the dev watchdog would end after 5 s.
const rows = await inV8<Row[]>("measure-entry.ts", ["win-release", "mac-release"], ["--watchdog-ms", "0"]);

console.log("| Question | Characters | Mean ms | Answered |\n| --- | --- | --- | --- |");

for (const row of rows.toSorted((a, b) => b.ms - a.ms)) {
  console.log(`| ${row.name} | ${row.length} | ${row.ms.toFixed(3)} | ${row.answered ? "yes" : "no"} |`);
}
