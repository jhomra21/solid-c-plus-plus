import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { appConfig, launchFor, parseSettings } from "../../engine/wasm/web/apps.ts";
import { WasmEngine } from "../../engine/wasm/web/wasm-host.ts";
import { SITE } from "./build.ts";

import type { AppName } from "../../engine/wasm/web/apps.ts";
import type { CreateScx } from "../../engine/wasm/web/scx-module.ts";

/**
 * Runs an app's bundle against the WebAssembly module in Bun, with no browser and no GPU (use_gpu = 0): the module's tree,
 * decoder, layout and text, the five-function Host and the same bundle the page loads. It is what CI can check without a
 * GPU (see engine/wasm/README.md), and it returns the tree dump the browser would return for the same page.
 *
 * Ways it can fail: the site is not built (names bun run web:build), or a bundle throws while it runs (the error passes up).
 * It does not draw, so it cannot show a GPU or canvas problem.
 */

export type NodeRun = {
  readonly tree: string;
  readonly afterTree: string;
  readonly memoryBefore: number;
  readonly memoryAfter: number;
};

const SETTLE_ROUNDS = 6;

async function settle(): Promise<void> {
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) await Promise.resolve();
}

type KeyedNode = { readonly id: number; readonly key?: string | null; readonly children?: readonly KeyedNode[] };

function centreOfKey(engine: WasmEngine, key: string) {
  // SAFETY: dump() is tree::dump_json, whose nodes have these fields.
  const root = JSON.parse(engine.dump()) as KeyedNode;
  const find = (node: KeyedNode): KeyedNode | undefined => (node.key === key ? node : node.children?.map(find).find((found) => found !== undefined));
  const id = find(root)?.id;
  const rect = id === undefined ? undefined : engine.measureRect(id);

  if (rect === undefined) throw new Error(`no element has the key "${key}"`);

  return { x: (rect[0] ?? 0) + (rect[2] ?? 0) / 2, y: (rect[1] ?? 0) + (rect[3] ?? 0) / 2 };
}

export async function runInBun(name: AppName, search: string, scale: number, toggle: boolean): Promise<NodeRun> {
  const settings = parseSettings(name, search);
  const config = appConfig(name);
  const site = resolve(SITE);
  const factory: { default: CreateScx } = await import(pathToFileURL(join(site, "scx.js")).href);
  const module = await factory.default({ locateFile: (file: string) => join(site, file) });
  const engine = new WasmEngine(module);

  for (const font of config.fonts) engine.addFont(new Uint8Array(await Bun.file(join(site, "fonts", font.file)).arrayBuffer()), font.weight);
  engine.create(config.opWords, config.stringBytes, config.atlasSide, config.clear, false, Math.round(settings.width * scale), Math.round(settings.height * scale));
  engine.setViewport(settings.width, settings.height, scale);
  Object.assign(globalThis, { __scx_host: engine.host(), scxLaunch: launchFor(name, settings) });
  await import(pathToFileURL(join(site, "runtime.js")).href);
  await import(pathToFileURL(join(site, "apps", `${name}.js`)).href);
  await settle();
  engine.apply();
  engine.layout();
  const memoryBefore = engine.memoryBytes();
  const tree = engine.dump();
  let afterTree = tree;

  if (toggle) {
    // A tap on the centre of the switch, as the page's toggle() does.
    const centre = centreOfKey(engine, "switch");

    engine.tap(centre.x, centre.y, 0);
    engine.dispatchEvents();
    await settle();
    engine.apply();
    engine.layout();
    afterTree = engine.dump();
  }

  const refusal = engine.refusal();

  if (refusal !== undefined) throw new Error(`the engine refused a batch: ${refusal.reason} ${refusal.detail}`);

  return { tree, afterTree, memoryBefore, memoryAfter: engine.memoryBytes() };
}
