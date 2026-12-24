/** Rule: [replays-exactly] (trees) over generated apps (D-63, T1); the failure list is the T1 table of tools/tear/README.md. */

import { propTest } from "@anomaly/tear/pbt/bun";
import { afterAll, expect } from "bun:test";

import { observe } from "../hosts/observe.ts";
import { killStrays } from "../hosts/native.ts";
import { appsFor, fail, SEED, TIMEOUT_MS } from "./mount-apps.ts";

propTest(
  "replays-exactly",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "mount" },
  appsFor(async (spec) => {
    // Both runs fresh: a shared first run would make this rule's result depend on which earlier case ran the app, and its failures
    // would not replay.
    const first = await observe(spec);
    const second = await observe(spec);

    for (const [index, side] of second.entries()) {
      if (side.tree !== first[index]?.tree) fail("replays-exactly", spec, side, "the second run built a different tree (ids included)");
    }
  }),
);

afterAll(() => {
  const strays = killStrays();

  expect(strays).toEqual([]);
});
