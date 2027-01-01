import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * [pins-run-every-commit] (T5 row 2): a pin is a file in tools/tear/pins that a rule runs as an `.example`, so it runs wherever the rule
 * runs: the tear `rules`, `pictures`, `models` and `text` jobs of .github/workflows/native.yml (Windows from ci.yml, macOS from macos.yml) run
 * the four parts of `test:props`, and the ubuntu wasm job of ci.yml runs it whole. A pin that no rule imports would be a file that checks
 * nothing, so this fails when one is not imported by a file of tools/tear/props or tools/tear/models.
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
    const workflow = (name: string): string => readFileSync(join(".github", "workflows", name), "utf8");
    const runs = (name: string, script: string): number => workflow(name).split(`run: bun run ${script}\n`).length - 1;

    expect(runs("native.yml", "test:props:trees")).toBe(1);
    expect(runs("native.yml", "test:props:pictures")).toBe(1);
    expect(runs("native.yml", "test:props:text")).toBe(1);
    expect(runs("ci.yml", "test:props")).toBe(1);

    for (const caller of ["ci.yml", "macos.yml"]) expect(workflow(caller)).toContain("uses: ./.github/workflows/native.yml");
  });
});
