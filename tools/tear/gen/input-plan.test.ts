import { describe, expect, test } from "bun:test";

import { plan } from "./input-plan.ts";
import type { Model, Planned } from "./input-plan.ts";
import type { InputSpec } from "./input-spec.ts";

import type { View } from "../hosts/session.ts";

/**
 * Pin of a failure the nightly run found (2026-12-24, the reload model, assertion press-is-the-hit, native-v8): a Pressable is held, a tap
 * lands on the root, then the press ends on the Pressable. The engine's tap is a down and an up, so its down replaces the held press and the
 * later up presses nothing; the model kept the press held and expected one. It is a model bug, not an engine one: the plan of a tap now
 * leaves nothing held. This runs on every commit with no host.
 */

const SPEC: InputSpec = {
  nodes: [
    { parent: -1, kind: "View", key: "n0", width: 400, height: 360, abs: undefined, text: undefined, clip: false, handler: "none", delay: 0, fill: "#202428ff" },
    { parent: 0, kind: "Pressable", key: "n1", width: 30, height: 20, abs: undefined, text: undefined, clip: false, handler: "style", delay: 0, fill: "#4f9ad9ff" },
  ],
};

const TREE = JSON.stringify({
  id: 1,
  type: "view",
  key: "n0",
  rect: { x: 0, y: 0, width: 400, height: 360 },
  children: [{ id: 2, type: "pressable", key: "n1", rect: { x: 0, y: 0, width: 30, height: 20 }, children: [] }],
});

const VIEW: View = { tree: TREE, log: [], other: [], reports: [], clock: 0, jsDelta: 0, errors: 0, nextTimer: null };

describe("the input plan", () => {
  test("[tap-releases-held] a tap while a press is held leaves nothing held, so the later up expects no press", () => {
    const held: Model = { spec: SPEC, waited: 0, held: { key: "n1" }, last: plan({ spec: SPEC, waited: 0, held: null, last: { op: "boot", logFrom: 0, presses: null, cmd: null, wait: false, idle: false, probe: false, cover: [] } }, VIEW, { op: "down", pick: 1, place: "centre" }).last };
    const tap: Planned = { op: "tap", pick: 0, place: "centre", burst: 1 };
    const afterTap = plan(held, VIEW, tap);

    expect(afterTap.held).toBeNull();

    const up = plan({ ...held, held: afterTap.held ?? null }, VIEW, { op: "up", pick: 1, place: "centre" });

    expect(up.last.presses).toEqual([]);
  });
});
