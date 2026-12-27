import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { WasmEngine } from "../../../engine/wasm/web/wasm-host.ts";
import { SITE } from "../../web/build.ts";
import { fontBytes, sharedFactory } from "./scene.ts";

import { resolveSpec } from "../gen/edits.ts";

import type { AppSpec } from "../gen/spec.ts";

/**
 * A generated app on the WebAssembly module, in this process (no browser, no GPU): the module as tools/web/node-run.ts loads it, the
 * gen-app bundle with its spec in `scxLaunch`, one fresh engine per run. It returns the tree dump after layout, ids included, and
 * what the engine said about the batch.
 *
 * Ways it can fail: the site is not built (run `bun run web:build`); the app throws while it runs (the error passes up, so a valid
 * spec that throws is a failure of the rule); the engine refuses a batch (reported in the result, not thrown).
 */

export const VIEWPORT = { width: 420, height: 400 } as const;
const OP_WORDS = 65_536;
const STRING_BYTES = 262_144;
const ATLAS_SIDE = 512;
const CLEAR = 0x121314ff;
const SETTLE_ROUNDS = 6;

export type Run = {
  /** The dump after layout, ids included. */
  readonly tree: string;
  /** What the app threw while it ran, from the import or from a task it queued. */
  readonly errors: readonly string[];
  /** The first refusal the engine reported, or an empty string. */
  readonly refusal: string;
};

let counter = 0;

async function settle(): Promise<void> {
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) await Promise.resolve();
}

/** A script is imported from a file of its own: a module is cached by its path and would keep the last run's host. */
async function importScript(script: string): Promise<void> {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "scx-tear-")));

  try {
    counter += 1;
    const file = join(directory, `${counter}.js`);

    writeFileSync(file, script);
    await import(pathToFileURL(file).href);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

let queue: Promise<void> = Promise.resolve();

/**
 * One run at a time: the app under test reads `__scx_host`, `scxLaunch` and `scxNextEdit` from globalThis, so a second run that started
 * before the first ended would write and edit through the first one's globals ([one-wasm-run]).
 */
export function runOnWasm(bundle: string, spec: AppSpec): Promise<Run> {
  const run = queue.then(() => runAlone(bundle, spec));

  queue = run.then(
    () => undefined,
    () => undefined,
  );

  return run;
}

async function runAlone(bundle: string, spec: AppSpec): Promise<Run> {
  const create = await sharedFactory();
  const site = resolve(SITE);
  const module = await create({ locateFile: (file: string) => join(site, file) });
  const engine = new WasmEngine(module);

  for (const [file, weight] of [
    ["Inter-Regular.ttf", 400],
    ["Inter-SemiBold.ttf", 600],
  ] as const) engine.addFont(await fontBytes(site, file), weight);
  engine.create(OP_WORDS, STRING_BYTES, ATLAS_SIDE, CLEAR, false, VIEWPORT.width, VIEWPORT.height);
  engine.setViewport(VIEWPORT.width, VIEWPORT.height, 1);
  // The spec goes through JSON as it does to the native host and into the printed app (-0 becomes 0), so every side runs the same values.
  const resolved = resolveSpec(spec).resolved;
  // SAFETY: JSON.parse of the resolved spec's own JSON is a resolved spec.
  const sent = JSON.parse(JSON.stringify(resolved)) as typeof resolved;

  Object.assign(globalThis, { __scx_host: engine.host(), scxLaunch: { spec: sent } });

  const errors: string[] = [];

  const caught = (message: string): void => {
    if (!errors.includes(message)) errors.push(message);
  };

  // An effect that throws makes Solid halt and call reportError, which the test runner counts as an uncaught error of the test; here it is the app's error.
  const reportError = globalThis.reportError;

  const onError = (error: Error): void => caught(error.message);
  const onRejection = (reason: Error | string): void => caught(String(reason));

  globalThis.reportError = onError;
  process.on("uncaughtException", onError);
  process.on("unhandledRejection", onRejection);

  try {
    await importScript(bundle);
    await settle();
    await Bun.sleep(0);

    // Each edit is its own batch, as it is on the native host: the engine applies the mount, then each edit.
    for (let edit = 0; edit < sent.edits.length; edit += 1) {
      engine.apply();
      // SAFETY: gen-app.tsx puts scxNextEdit on globalThis when it runs.
      (globalThis as { scxNextEdit?: () => void }).scxNextEdit?.();
      await settle();
      await Bun.sleep(0);
    }
  } catch (thrown) {
    caught(thrown instanceof Error ? thrown.message : String(thrown));
  } finally {
    globalThis.reportError = reportError;
    process.off("uncaughtException", onError);
    process.off("unhandledRejection", onRejection);
  }

  const applied = engine.apply();

  engine.layout();
  const refusal = engine.refusal() ?? (applied.reason === "none" ? undefined : applied);

  return { tree: engine.dump(), errors, refusal: refusal === undefined ? "" : `${refusal.reason} ${refusal.detail}` };
}
