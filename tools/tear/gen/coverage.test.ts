import { describe, expect, test } from "bun:test";

import { gen, property, sample } from "@anomaly/tear/pbt";

import { SCHEMA_TABLES, withProp } from "./tables.ts";
import { coverageLabels, writeGen } from "./writes.ts";

import type { PropInfo } from "../../../schema/generated/schema.ts";

/**
 * The T0 row [coverage-names-all]: the value generator reads schema/generated, a coverage requirement names every prop,
 * shorthand and token, and a run fails when one never appeared. Ways this can fail, each a case below:
 *  1. A prop or shorthand of the tables is never generated. [every-label-appears]
 *  2. A prop added to a copy of the schema is not generated, or its values break its own bounds. [added-prop-generated]
 *  3. The coverage requirement passes when a label never appears, so it checks nothing. [unmet-coverage-fails]
 */

const EXTRA_NUMBER: PropInfo = { name: "extraGlow", id: 90, kind: "f32", layout: false, min: 2, max: 5, defaultValue: 3, enumName: null, group: null };
const EXTRA_TEXT: PropInfo = { name: "extraTag", id: 91, kind: "str", layout: false, min: 1, max: 4, defaultValue: 0, enumName: null, group: null };
const EXTRA_ENUM: PropInfo = { name: "extraAlign", id: 92, kind: "enum", layout: false, min: null, max: null, defaultValue: 0, enumName: "alignItems", group: null };
const EXTRA_COLOR: PropInfo = { name: "extraTint", id: 93, kind: "color", layout: false, min: null, max: null, defaultValue: 0, enumName: null, group: null };

function labelsOf(tables: typeof SCHEMA_TABLES, count: number): ReadonlySet<string> {
  const labels = new Set<string>();

  for (const drawn of sample(writeGen(tables), { seed: 1, count })) {
    for (const label of drawn.labels) labels.add(label);
  }

  return labels;
}

describe("the value generator follows the tables", () => {
  test("[every-label-appears] every prop, shorthand and token is generated, valid and invalid", () => {
    const required = coverageLabels(SCHEMA_TABLES);
    const seen = labelsOf(SCHEMA_TABLES, 6000);

    expect(required.length).toBeGreaterThan(SCHEMA_TABLES.props.length + SCHEMA_TABLES.shorthands.length);
    expect(required.filter((label) => !seen.has(label))).toEqual([]);
  });

  test("[added-prop-generated] a prop added to a copy of the schema is generated within its bounds", () => {
    const tables = [EXTRA_NUMBER, EXTRA_TEXT, EXTRA_ENUM, EXTRA_COLOR].reduce(withProp, SCHEMA_TABLES);
    const required = coverageLabels(tables);

    for (const name of ["extraGlow", "extraTag", "extraAlign", "extraTint"]) {
      expect(required).toContain(`prop:${name}:valid`);
      expect(required).toContain(`prop:${name}:invalid`);
    }

    const drawn = sample(writeGen(tables), { seed: 2, count: 8000 });
    const writes = drawn.map((entry) => entry.value).filter((write) => write.key === "extraGlow" || write.key === "extraTag");
    const glow = writes.filter((write) => write.key === "extraGlow" && write.valid).map((write) => write.value);
    const tags = writes.filter((write) => write.key === "extraTag" && write.valid).map((write) => String(write.value));
    const badTags = writes.filter((write) => write.key === "extraTag" && !write.valid).map((write) => write.value);

    expect(glow.length).toBeGreaterThan(5);
    expect(glow.every((value) => Number(value) >= 2 && Number(value) <= 5)).toBe(true);
    expect(tags.length).toBeGreaterThan(5);
    expect(tags.every((tag) => [...tag].length >= 1 && [...tag].length <= 4)).toBe(true);
    expect(badTags.some((value) => value === "")).toBe(true);
    expect(badTags.some((value) => value === "xxxxx")).toBe(true);
    const seen = labelsOf(tables, 8000);

    expect(required.filter((label) => !seen.has(label))).toEqual([]);
  });

  test("[unmet-coverage-fails] a label that never appears fails the run", () => {
    const never = property(gen.int({ min: 0, max: 3 }), () => undefined).cover("prop:missing:valid", 0);

    expect(() => never.check({ seed: 1, maxRuns: 20, failureDir: "none" })).toThrow(/InsufficientCoverage|coverage/iu);
  });
});
