/**
 * The pinned counterexamples of the reload model (models/reload.tear.ts), which takes no examples: one case each, on every native
 * backend of this machine, checked by the model's own rules. The title is the model assertion the pin failed.
 */

import { gen, property, registerProfile } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";

import { BACKENDS } from "../../e2e/js.ts";
import { checkSide } from "../gen/input-checks.ts";
import { BOOT } from "../gen/input-plan.ts";
import { normalise } from "../gen/input-spec.ts";
import { checkReload } from "../gen/reload-checks.ts";
import { killStrays, nativeMissing } from "../hosts/native.ts";
import { ReloadRig } from "../hosts/reload-host.ts";
import { OLD_APP_ERROR_AFTER_RELOAD } from "../pins/old-app-error-after-reload.ts";
import type { ReloadPair } from "../pins/old-app-error-after-reload.ts";
import { NATIVE_HERE, SEED, TIMEOUT_MS } from "./support.ts";
import { afterAll } from "bun:test";

registerProfile("reload-pins", { maxRuns: 1, totalGenerationTimeoutMs: TIMEOUT_MS }, "pr");

async function oldAppErrorAfterReload(pin: ReloadPair): Promise<void> {
  const a = normalise(pin.a);
  const b = normalise(pin.b);

  for (const backend of BACKENDS.filter((each) => nativeMissing(each) === undefined)) {
    const rig = await ReloadRig.open(backend, a, b);

    try {
      await rig.run([{ step: "pointer", action: "tap", x: 5, y: 5, burst: 2 }]);
      await rig.reload("ok", false);
      const seen = await rig.seen();
      const side = `native-${backend.name}`;

      checkReload(side, seen);
      checkSide(side, seen.view, { spec: b, waited: seen.view.clock, held: null, last: { ...BOOT, op: "reload", logFrom: seen.view.log.length } });
    } finally {
      await rig.close();
    }
  }
}

propTest("throw-once", { seed: SEED, timeout: TIMEOUT_MS, profile: "reload-pins" }, property(gen.constant(OLD_APP_ERROR_AFTER_RELOAD), oldAppErrorAfterReload));

afterAll(() => {
  if (!NATIVE_HERE) console.log("reload pins: SKIPPED, no native build");
  killStrays();
});
