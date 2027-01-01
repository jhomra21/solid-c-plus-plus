/** The same cases in our V8 (rows 32 and 33): core/ is bundled and run by scx-js-run (v8-run.ts). */
import { expect, test } from "bun:test";

import { EXPECTED, results } from "./cases.ts";
import type { Results } from "./cases.ts";
import { inV8 } from "./v8-run.ts";

const engine = await inV8<Results>("v8-entry.ts", ["win-debug", "mac-debug", "win-release", "mac-release"]);

test("[fold-in-v8]", () => {
  expect(results().folded).toEqual(EXPECTED.folded);
  expect(engine.folded).toEqual(EXPECTED.folded);
  expect(engine.found).toEqual(EXPECTED.found);
});

test("[answers-in-v8]", () => {
  expect(results().answered).toEqual(EXPECTED.answered);
  expect(engine.answered).toEqual(EXPECTED.answered);
});
