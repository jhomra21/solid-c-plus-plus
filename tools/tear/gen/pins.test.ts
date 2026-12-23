import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * [pins-run-every-commit] (T5 row 2): a pin is a file in tools/tear/pins that a rule runs as an `.example`, so it runs wherever the rule
 * runs: `test:props` is a step of the tear `rules` job on Windows and macOS and of the ubuntu wasm job in .github/workflows/ci.yml. A pin
 * that no rule imports would be a file that checks nothing, so this fails when one is not imported by a file of tools/tear/props or
 * tools/tear/models.
 */

const PINS = join("tools", "tear", "pins");
const RULE_DIRECTORIES = [join("tools", "tear", "props"), join("tools", "tear", "models")];

function importedNames(): string {
  return RULE_DIRECTORIES.flatMap((directory) => readdirSync(directory).filter((name) => name.endsWith(".ts")).map((name) => readFileSync(join(directory, name), "utf8"))).join("\n");
}

describe("pins", () => {
  test("every pin is imported by a rule that runs it", () => {
    const imported = importedNames();
    const pins = readdirSync(PINS).filter((name) => name.endsWith(".ts"));

    expect(pins.filter((name) => !imported.includes(`../pins/${name}`))).toEqual([]);
  });

  test("the CI jobs that run the rules run the property tests, which import the pins", () => {
    const workflow = readFileSync(join(".github", "workflows", "ci.yml"), "utf8");
    const steps = workflow.split("run: bun run test:props").length - 1;

    // The tear `rules` job (one step for both OSes) and the ubuntu wasm job.
    expect(steps).toBe(2);
  });
});
