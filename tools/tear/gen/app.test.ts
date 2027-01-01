/**
 * The checks of the app generator (T1 rows 1, 2, 5, 11, 16 of tools/tear/README.md), written before the generator's code:
 *  1. Generated apps are mostly trivial. [coverage-shares]
 *  2. The generator makes invalid apps, or shrinks to one. [valid-by-construction]
 *  5. The interpreter is large enough to hide a bug. [interpreter-is-small]
 * 11. The spec changes on its way to the native process. [spec-transport]
 * 16. A color integer outside 0 to 2^32 - 1 is not refused or not generated. [color-range]
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { sample } from "@anomaly/tear/pbt";

import { bitsOf, propInfo } from "../../../packages/solid/src/props.ts";

import type { PropValue } from "../../../packages/solid/src/props.ts";
import { fnv1a, observe } from "../hosts/observe.ts";
import { appGen, textGen } from "./app.ts";
import { labelsOf, REQUIRED_LABELS, textClass, validateSpec } from "./spec.ts";
import { SCHEMA_TABLES } from "./tables.ts";
import { invalidFor } from "./values.ts";

import { propStyle } from "./edits.ts";

import type { AppSpec } from "./spec.ts";
import type { Json } from "./values.ts";

const DRAWN = 2000;
const MIN_SHARE_PERCENT = 3;

const specs: readonly AppSpec[] = sample(appGen(SCHEMA_TABLES), { seed: 1, count: DRAWN }).map((drawn) => drawn.value);

function bitsOrText(name: string, value: Json): void {
  const info = propInfo(name);

  if (info.kind === "str") {
    expect(value).toBe(String(value));

    return;
  }

  // SAFETY: bitsOf takes a PropValue and a value of a plain prop is one; a bad one is what this test looks for.
  bitsOf(info, value as PropValue);
}

describe("the app generator", () => {
  test("[coverage-shares] every label has a share of the drawn apps, and the sizes stay small", () => {
    const counts = new Map<string, number>();

    for (const spec of specs) {
      for (const label of labelsOf(spec)) counts.set(label, (counts.get(label) ?? 0) + 1);
    }

    const shares = REQUIRED_LABELS.map((label) => [label, ((counts.get(label) ?? 0) * 100) / DRAWN] as const);

    console.log(`app shares of ${DRAWN} apps: ${shares.map(([label, share]) => `${label} ${share.toFixed(1)}%`).join(", ")}`);
    expect(shares.filter(([, share]) => share < MIN_SHARE_PERCENT)).toEqual([]);
    expect(Math.max(...specs.map((spec) => spec.nodes.length))).toBeLessThanOrEqual(30);
    expect(Math.min(...specs.map((spec) => spec.nodes.length))).toBe(1);
  });

  test("[valid-by-construction] every spec is valid and every property value passes the call-site check", () => {
    for (const spec of specs) {
      expect(validateSpec(spec)).toBeUndefined();

      for (const node of spec.nodes) {
        // Shorthands too, and no element prop: what the app's style write does first.
        expect(() => propStyle(node.style)).not.toThrow();

        for (const entry of node.props ?? []) expect(() => bitsOrText(entry.key, entry.value)).not.toThrow();

        for (const entry of node.style) {
          // `direction` in a style is the shorthand; the prop of that name is set on the element.
          if (SCHEMA_TABLES.props.some((info) => info.name === entry.key && info.element !== true)) {
            expect(() => bitsOrText(entry.key, entry.value)).not.toThrow();
          }
        }
      }
    }
  });

  test("[valid-by-construction] validateSpec refuses each way a spec can be wrong", () => {
    const view = { parent: -1, kind: "View", style: [] } as const;

    expect(validateSpec({ nodes: [] })).toContain("no node");
    expect(validateSpec({ nodes: [{ ...view, kind: "Text", text: "a" }] })).toContain("root");
    expect(validateSpec({ nodes: [view, { parent: 1, kind: "View", style: [] }] })).toContain("parent");
    expect(validateSpec({ nodes: [view, { parent: 0, kind: "View", style: [], text: "a" }] })).toContain("has text");
    expect(validateSpec({ nodes: [view, { parent: 0, kind: "Text", style: [], text: "a" }, { parent: 1, kind: "View", style: [] }] })).toContain("under a Text");
  });

  test("[interpreter-is-small] gen-app is one file of under 150 lines", () => {
    const source = readFileSync(join("tools", "tear", "app", "gen-app.tsx"), "utf8");

    expect(source.split("\n").length).toBeLessThan(150);
  });

  test("[spec-transport] every text class reaches the native host as it reaches WebAssembly", async () => {
    const classes = new Set<string>();
    const texts = sample(textGen(), { seed: 3, count: 400 }).map((drawn) => drawn.value);
    const chosen = texts.filter((text) => !classes.has(textClass(text)) && classes.add(textClass(text)));

    expect(classes.size).toBeGreaterThanOrEqual(9);

    for (const text of chosen) {
      const spec: AppSpec = {
        nodes: [
          { parent: -1, kind: "View", style: [] },
          { parent: 0, kind: "Text", style: [], text },
        ],
      };

      const [wasm, ...native] = await observe(spec);

      for (const side of native) expect({ class: textClass(text), tree: fnv1a(side.tree) }).toEqual({ class: textClass(text), tree: fnv1a(wasm?.tree ?? "") });

      const clean = !["nul", "lone-surrogate"].includes(textClass(text)) && text !== "";

      if (clean) expect(wasm?.tree).toContain(JSON.stringify(text).slice(1, -1));
    }
  }, 120_000);

  test("[color-range] an integer color outside 0 to 2^32 - 1 is refused, generated as invalid, and the bounds are accepted", () => {
    const fill = propInfo("fill");

    for (const bad of [-1, 2 ** 32, 2 ** 40, 1e30]) expect(() => bitsOf(fill, bad)).toThrow(/color number/u);

    expect(bitsOf(fill, 0)).toBe(0);
    expect(bitsOf(fill, 2 ** 32 - 1)).toBe(2 ** 32 - 1);
    const fillInfo = SCHEMA_TABLES.props.find((info) => info.name === "fill");

    if (fillInfo === undefined) throw new Error("no fill prop");
    const invalid = sample(invalidFor(fillInfo, SCHEMA_TABLES), { seed: 1, count: 400 }).map((drawn) => drawn.value);

    expect(invalid.some((value) => Number.isInteger(value) && (Number(value) < 0 || Number(value) > 2 ** 32 - 1))).toBe(true);

    // Other invalid values (an array) are refused earlier, in setProp; bitsOf is the range check of the integers.
    for (const value of invalid.filter((each) => Number.isInteger(each))) {
      // SAFETY: an integer is a PropValue.
      expect(() => bitsOf(fill, value as PropValue)).toThrow();
    }
  });
});
