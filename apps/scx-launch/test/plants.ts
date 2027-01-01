/**
 * Planted bugs for the rules of this folder, in the form of tools/tear/plants: a source patch applied as the file is loaded,
 * read or bundled, when SCX_PLANT_BUG names it. Nothing on disk changes, and a patch that does not match exactly once throws.
 * `bun run launch:test:plants` runs each and wants the named rule, and only a failure of it, to fail.
 */

export type Plant = {
  readonly rule: string;
  readonly file: string;
  readonly find: string;
  readonly replace: string;
  /** The test file that holds the rule, or for a check of the generators, the command and what it must print. */
  readonly test?: string;
  readonly command?: readonly string[];
  readonly says?: string;
};

const CORE = "apps/scx-launch/core";
const PROPS = "apps/scx-launch/test/core.prop.test.ts";
const TABLES = "apps/scx-launch/test/core.test.ts";
const V8 = "apps/scx-launch/test/v8.test.ts";

const MATCH = `${CORE}/match.ts`;
const USAGE = `${CORE}/usage.ts`;
const FOLD = `${CORE}/fold.ts`;
const NUMBER = `${CORE}/answers/number.ts`;
const MATH = `${CORE}/answers/math.ts`;
const UNITS = `${CORE}/answers/units.ts`;
const ZONES = `${CORE}/answers/zones.ts`;

const GEN_ZONES = ["tools/zones/gen-zones.ts", "--check"];

export const PLANTS: readonly Plant[] = [
  { rule: "rank-is-stable", test: PROPS, file: MATCH, find: "compare(a.entry.app.id, b.entry.app.id),", replace: "0," },
  { rule: "longer-matches-fewer", test: PROPS, file: MATCH, find: "key.folded.includes(query),", replace: "query.length > 1 && key.folded.includes(query)," },
  { rule: "math-equals-reference", test: PROPS, file: MATH, find: "const right = this.signed().value;", replace: "const right = this.product().value;" },
  { rule: "units-roundtrip", test: PROPS, file: UNITS, find: "subtract(value, target.offset)", replace: "add(value, target.offset)" },
  { rule: "zones-equal-reference", test: PROPS, file: ZONES, find: "change.at <= instant && change.at >= latest.at", replace: "change.at < instant && change.at >= latest.at" },
  { rule: "[learned-needs-two]", test: TABLES, file: USAGE, find: 'before?.last === id ? id : (before?.pinned ?? "")', replace: "id" },
  { rule: "[unit-values]", test: TABLES, file: UNITS, find: '"lb", "0.45359237"', replace: '"lb", "0.4535924"' },
  { rule: "[unit-names]", test: TABLES, file: UNITS, find: "return CASED.get(spaced) ?? WORDS.get(fold(spaced));", replace: "return WORDS.get(fold(spaced));" },
  { rule: "[answer-not-app]", test: TABLES, file: MATH, find: "result.operations === 0 ? null", replace: "result.operations < 0 ? null" },
  { rule: "[answer-limits]", test: TABLES, file: MATH, find: "const MAX_DEPTH = 64;", replace: "const MAX_DEPTH = 500;" },
  { rule: "[exact-limit]", test: TABLES, file: NUMBER, find: "const MAX_BITS = 1024;", replace: "const MAX_BITS = 4096;" },
  { rule: "[exact-work]", test: TABLES, file: NUMBER, find: "const EXACT_WORK = 16_384;", replace: "const EXACT_WORK = 100_000_000;" },
  { rule: "[math-no-answer]", test: TABLES, file: NUMBER, find: "if (d === 0n) return null;", replace: "if (d === 0n) return { exact: true, n: 0n, d: 1n };" },
  { rule: "[answer-copy]", test: TABLES, file: NUMBER, find: "copy: `${sign}${text}` };", replace: "copy: `${sign}${group(text)}` };" },
  { rule: "[fold-decomposed]", test: TABLES, file: FOLD, find: "return TABLE.get(point) ?? String.fromCodePoint(point);", replace: "return TABLE.get(point) || String.fromCodePoint(point);" },
  { rule: "[no-missing-functions]", test: TABLES, file: FOLD, find: "return folded;", replace: "return folded.toLowerCase();" },
  { rule: "[usage-damaged]", test: TABLES, file: USAGE, find: 'if (lines.at(-1) !== "") return', replace: "if (lines.length === 0) return" },
  { rule: "[usage-caps]", test: TABLES, file: USAGE, find: "if (entries.length < limit)", replace: "if (entries.length < limit * 4)" },
  { rule: "[usage-clock-back]", test: TABLES, file: USAGE, find: "Math.max(0, now - entry.at)", replace: "(now - entry.at)" },
  { rule: "[zone-gap-and-overlap]", test: TABLES, file: ZONES, find: "Math.min(...valid)", replace: "Math.max(...valid)" },
  { rule: "[zone-day]", test: TABLES, file: ZONES, find: 'days > 0 ? " tomorrow" : " yesterday"', replace: 'days > 0 ? " yesterday" : " tomorrow"' },
  { rule: "[zone-names]", test: TABLES, file: ZONES, find: "map.set(short, id);", replace: "if (!map.has(short)) map.set(short, id);" },
  { rule: "[download-retried]", test: "apps/scx-launch/test/download.test.ts", file: "tools/zones/pinned.ts", find: "const ATTEMPTS = 4;", replace: "const ATTEMPTS = 1;" },
  { rule: "[download-wrong-hash]", test: "apps/scx-launch/test/download.test.ts", file: "tools/zones/pinned.ts", find: "if (actual !== pin.sha256) throw", replace: 'if (actual === "") throw' },
  {
    rule: "[fold-in-v8]",
    test: V8,
    file: FOLD,
    find: "return TABLE.get(point) ?? String.fromCodePoint(point);",
    replace: 'return String.fromCodePoint(point).normalize("NFD").replaceAll(/[\\u0300-\\u036f]/gu, "").toLowerCase();',
  },
  { rule: "[answers-in-v8]", test: V8, file: NUMBER, find: 'const grouped = whole.replaceAll(/\\B(?=(\\d{3})+$)/gu, ",");', replace: 'const grouped = BigInt(whole).toLocaleString("en-US");' },
  // Row 44: the generator compares the table, as the launcher reads it, with the source.
  { rule: "zone-table-equals-source", command: GEN_ZONES, says: "the table differs from the source", file: ZONES, find: "change.at <= instant && change.at >= latest.at", replace: "change.at < instant && change.at >= latest.at" },
  // Row 35: a download that differs from its pin, and a generated file that differs from what the pins give.
  { rule: "pin-refused", command: GEN_ZONES, says: 'SHA-256 mismatch for "tzdata"', file: "tools/zones/pinned.ts", find: "const pin = pinOf(name);", replace: 'const pin = { ...pinOf(name), sha256: "0".repeat(64) };' },
  { rule: "generated-file-drifts", command: GEN_ZONES, says: "stale: apps/scx-launch/core/answers/zone-data.ts", file: "tools/zones/gen-zones.ts", find: "// Generated by tools/zones/gen-zones.ts", replace: "// Made by tools/zones/gen-zones.ts" },
];

/** The source with the plant named by SCX_PLANT_BUG applied, if this is its file. */
export function planted(path: string, source: string): string {
  const name = process.env["SCX_PLANT_BUG"];

  if (name === undefined || name === "") return source;
  const plant = PLANTS.find((candidate) => candidate.rule === name);

  if (plant === undefined) throw new Error(`SCX_PLANT_BUG=${name}: no such plant`);

  if (!path.replaceAll("\\", "/").endsWith(plant.file)) return source;
  const places = source.split(plant.find).length - 1;

  if (places !== 1) throw new Error(`plant ${name}: "${plant.find}" is in ${plant.file} ${places} times, not once`);

  return source.replace(plant.find, () => plant.replace);
}
