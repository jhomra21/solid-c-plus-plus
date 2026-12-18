/**
 * Checks that every failure written down before the code has an E2E case. The failure lists are the
 * header comments of engine/js/include/scx/js/runtime.h,
 * packages/solid/src/op-writer.ts, packages/solid/src/shadow-tree.ts and the header of tools/e2e/events.test.ts; each entry ends with its case name in brackets. This test reads
 * those comments and fails when a name has no test titled with it in the E2E files that run the real
 * executables, or when a test is titled with a name no list has (a list that lost an entry).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const LISTS: readonly (readonly [string, readonly string[]])[] = [
  [join("engine", "js", "include", "scx", "js", "runtime.h"), ["js-bridge.test.ts"]],
  [join("packages", "solid", "src", "op-writer.ts"), ["solid-writer.test.ts"]],
  [join("packages", "solid", "src", "shadow-tree.ts"), ["solid-writer.test.ts"]],
  // The M3 list is the header of its own test file; the memory-growth row is a case of wasm.test.ts.
  [join("tools", "e2e", "events.test.ts"), ["events.test.ts", "wasm.test.ts"]],
  // Phase 2 M6: the header of dev.test.ts (22 rows). Cases that cannot run everywhere are test.skipIf(...)(...).
  [join("tools", "e2e", "dev.test.ts"), ["dev.test.ts"]],
];

/** The names in brackets inside the comment lines of a source file. */
function namesIn(path: string): string[] {
  const names: string[] = [];

  for (const line of readFileSync(path, "utf8").split(/\r?\n/u)) {
    if (!/^\s*(\*|\/\/)/u.test(line)) continue;

    for (const match of line.matchAll(/\[([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\]/gu)) {
      if (match[1] !== undefined) names.push(match[1]);
    }
  }

  return names;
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
      expect(listed.filter((name) => !titled.includes(name))).toEqual([]);
    });
  }

  test("no case names a failure that no list has", () => {
    const listed = new Set(LISTS.flatMap(([list]) => namesIn(list)));
    const extra = ["js-bridge.test.ts", "solid-writer.test.ts", "events.test.ts"].flatMap(testTitles).filter((name) => !listed.has(name));

    expect(extra).toEqual([]);
  });
});
