/**
 * Checks that every failure written down before the code has an E2E case. The failure lists are the
 * header comments of engine/js/include/scx/js/runtime.h,
 * packages/solid/src/op-writer.ts, packages/solid/src/shadow-tree.ts and the header of tools/e2e/events.test.ts; each entry ends with its case name in brackets. This test reads
 * those comments and fails when a name has no test titled with it in the E2E files that run the real
 * executables, or when a test is titled with a name no list has (a list that lost an entry).
 *
 * A row may instead end in `[rule:<name>]` (tear T5, D-63): the row is held by a generated test, and the name must be one a tear test
 * asserts: the title of a `propTest` in tools/tear/props, or an assertion of a model (MODEL_RULES in tools/tear/plants/plants.ts, which
 * must appear in the model's checks). A row that names a rule no tear test asserts fails, so a row cannot be deleted for a rule that is
 * not there. No existing row uses it yet; the cases at the end of this file prove the check with a made-up list.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { MODEL_RULES } from "../tear/plants/plants.ts";

const LISTS: readonly (readonly [string, readonly string[]])[] = [
  [join("engine", "js", "include", "scx", "js", "runtime.h"), ["js-bridge.test.ts"]],
  [join("packages", "solid", "src", "op-writer.ts"), ["solid-writer.test.ts"]],
  [join("packages", "solid", "src", "shadow-tree.ts"), ["solid-writer.test.ts"]],
  // The M3 list is the header of its own test file; the memory-growth row is a case of wasm.test.ts.
  [join("tools", "e2e", "events.test.ts"), ["events.test.ts", "wasm.test.ts"]],
  // Phase 2 M6: the header of dev.test.ts (22 rows). Cases that cannot run everywhere are test.skipIf(...)(...).
  [join("tools", "e2e", "dev.test.ts"), ["dev.test.ts"]],
  // Phase 3 M0: the cases that need no engine are in schema.test.ts, the rest in text-input.test.ts.
  [join("tools", "e2e", "schema.test.ts"), ["schema.test.ts", "text-input.test.ts"]],
  // Step L1b: the service bridge. The cases that need no worker are in services-headless.test.ts, the loop's in wake.test.ts.
  [join("tools", "e2e", "services.test.ts"), ["services.test.ts", "services-headless.test.ts", "wake.test.ts", "race.test.ts", "wasm.test.ts"]],
  // Phase 3 M1: the row about eviction within a frame is a case of text-cache.test.ts, as the design says.
  [join("tools", "e2e", "text-layout.test.ts"), ["text-layout.test.ts", "text-cache.test.ts"]],
  // Phase 3 M1, second stage: carets, hits and selection rectangles, and the Unicode conformance data.
  [join("tools", "e2e", "text-caret.test.ts"), ["text-caret.test.ts", "text-conformance.test.ts"]],
  // Phase 3 M2: text that wraps in the tree.
  [join("tools", "e2e", "text-wrap.test.ts"), ["text-wrap.test.ts"]],
];

/** The names in brackets inside the comment lines of a source file. */
function namesIn(path: string): string[] {
  const names: string[] = [];

  for (const line of readFileSync(path, "utf8").split(/\r?\n/u)) {
    if (!/^\s*(\*|\/\/)/u.test(line)) continue;

    for (const match of line.matchAll(/\[((?:rule:)?[a-z][a-z0-9]*(?:-[a-z0-9]+)*)\]/gu)) {
      if (match[1] !== undefined) names.push(match[1]);
    }
  }

  return names;
}

const RULE_PREFIX = "rule:";
const PROPS = join("tools", "tear", "props");
const MODEL_CHECKS = ["input-checks.ts", "reload-checks.ts", "service-checks.ts"].map((file) => join("tools", "tear", "gen", file));

/** The names a tear test asserts: the `propTest` titles, and the model assertions that the models' checks really name. */
function tearRuleNames(): ReadonlySet<string> {
  const names = new Set<string>();

  for (const file of readdirSync(PROPS).filter((name) => name.endsWith(".prop.test.ts"))) {
    for (const match of readFileSync(join(PROPS, file), "utf8").matchAll(/propTest\(\s*"([a-z0-9-]+)"/gu)) {
      if (match[1] !== undefined) names.add(match[1]);
    }
  }

  const checks = MODEL_CHECKS.map((file) => readFileSync(file, "utf8")).join("\n");

  for (const name of MODEL_RULES) {
    if (checks.includes(`"${name}"`)) names.add(name);
  }

  return names;
}

/** The listed names that no test holds: a case title for a plain name, a tear assertion for `rule:<name>`. */
export function unheld(listed: readonly string[], titled: readonly string[], rules: ReadonlySet<string>): string[] {
  return listed.filter((name) => (name.startsWith(RULE_PREFIX) ? !rules.has(name.slice(RULE_PREFIX.length)) : !titled.includes(name)));
}

function testTitles(file: string): string[] {
  const text = readFileSync(join("tools", "e2e", file), "utf8");

  return [...text.matchAll(/\btest(?:\.skipIf\(.*?\))?\(\s*[`"]\[([a-z0-9-]+)\]/gu)].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
}

describe("every listed failure has an E2E case", () => {
  for (const [list, file] of LISTS) {
    test(`${list} -> ${file.join(", ")}`, () => {
      const listed = [...new Set(namesIn(list))];
      const titled = file.flatMap(testTitles);

      expect(listed.length).toBeGreaterThan(3);
      expect(unheld(listed, titled, tearRuleNames())).toEqual([]);
    });
  }

  test("no case names a failure that no list has", () => {
    const listed = new Set(LISTS.flatMap(([list]) => namesIn(list)));
    const extra = ["js-bridge.test.ts", "solid-writer.test.ts", "events.test.ts"].flatMap(testTitles).filter((name) => !listed.has(name));

    expect(extra).toEqual([]);
  });
});

describe("a row that names a tear rule", () => {
  const DIRECTORY = join("artifacts", "e2e", "failure-list");

  function listOf(row: string): string {
    mkdirSync(DIRECTORY, { recursive: true });
    const path = join(DIRECTORY, "list.ts");

    writeFileSync(path, `/**\n * Ways it can fail:\n *  1. A thing breaks -> a rule holds it. ${row}\n */\n`);

    return path;
  }

  test("is held when a tear test asserts the name, as a property title and as a model assertion", () => {
    expect(tearRuleNames().has("edits-equal-fresh")).toBe(true);
    expect(tearRuleNames().has("reload-leaves-nothing")).toBe(true);
    expect(unheld(namesIn(listOf("[rule:edits-equal-fresh]")), [], tearRuleNames())).toEqual([]);
    expect(unheld(namesIn(listOf("[rule:throw-once]")), [], tearRuleNames())).toEqual([]);
  });

  test("fails when no tear test asserts the name", () => {
    expect(unheld(namesIn(listOf("[rule:edits-are-equal-to-fresh]")), [], tearRuleNames())).toEqual(["rule:edits-are-equal-to-fresh"]);
    expect(unheld(namesIn(listOf("[rule:throw-once-ish] and [edits-equal-fresh]")), ["edits-equal-fresh"], tearRuleNames())).toEqual(["rule:throw-once-ish"]);
  });

  test("a plain name is still held only by a case title, never by a tear rule", () => {
    expect(unheld(namesIn(listOf("[edits-equal-fresh]")), [], tearRuleNames())).toEqual(["edits-equal-fresh"]);
  });
});
