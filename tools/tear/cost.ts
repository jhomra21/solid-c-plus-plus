import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { sample } from "@anomaly/tear/pbt";

import { BACKENDS } from "../e2e/js.ts";
import { appGen } from "./gen/app.ts";
import { SCHEMA_TABLES } from "./gen/tables.ts";
import { genAppBundle } from "./hosts/bundle.ts";
import { nativeMissing, openNative } from "./hosts/native.ts";
import { runOnWasm } from "./hosts/wasm.ts";

/**
 * What one case costs on each side (T1 row [step-times]): the same 20 generated apps (seed 1) run on the WebAssembly module in this
 * process and on the native host (one `scx-app --drive` child each, state and tree read), as milliseconds per case. Written to
 * artifacts/tear/t1/cost.json; a side with no build here is named, not left out silently.
 */

const CASES = 20;
const DIRECTORY = join("artifacts", "tear", "t1");

const specs = sample(appGen(SCHEMA_TABLES), { seed: 1, count: CASES }).map((drawn) => drawn.value);
const bundleStart = performance.now();
const bundle = await genAppBundle();
const bundleMs = performance.now() - bundleStart;

// The first case of each side pays for loading the module or the fonts; it is measured and kept out of the mean.
async function perCase(run: (index: number) => Promise<void>): Promise<{ readonly firstMs: number; readonly meanMs: number }> {
  const first = performance.now();

  await run(0);
  const firstMs = performance.now() - first;
  const rest = performance.now();

  for (let index = 1; index < specs.length; index += 1) await run(index);

  return { firstMs, meanMs: (performance.now() - rest) / (specs.length - 1) };
}

const wasm = await perCase(async (index) => {
  await runOnWasm(bundle, specs[index] ?? specs[0] ?? { nodes: [] });
});

const native: Record<string, { readonly firstMs: number; readonly meanMs: number } | string> = {};

for (const backend of BACKENDS) {
  const missing = nativeMissing(backend);

  native[backend.name] =
    missing ??
    (await perCase(async (index) => {
      const host = await openNative(backend, bundle, specs[index] ?? { nodes: [] });

      try {
        await host.state();
        await host.tree();
      } finally {
        await host.close();
      }
    }));
}

mkdirSync(DIRECTORY, { recursive: true });

const report = { platform: process.platform, cases: CASES, bundleMs, wasm, native };

writeFileSync(join(DIRECTORY, "cost.json"), `${JSON.stringify(report, null, 2)}\n`);

console.log(`cost per case: wasm ${wasm.meanMs.toFixed(0)} ms; native ${JSON.stringify(native)}; bundle ${bundleMs.toFixed(0)} ms`);
