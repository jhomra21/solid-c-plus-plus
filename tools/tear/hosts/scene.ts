import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { createElement, opsView, render, setProp } from "@scx/solid";

import { appConfig } from "../../../engine/wasm/web/apps.ts";
import { WasmEngine } from "../../../engine/wasm/web/wasm-host.ts";
import { commitPending, insertNode } from "../../../packages/solid/src/renderer.ts";
import { ELEMENT_NAMES } from "../gen/writes.ts";
import { SITE } from "../../web/build.ts";

import type { CreateScx } from "../../../engine/wasm/web/scx-module.ts";
import type { SceneNode } from "@scx/solid";

import type { ElementName, Write } from "../gen/writes.ts";

/**
 * One engine and one element of each type, in this process: the WebAssembly module as tools/web/node-run.ts loads it (build/web, no GPU), the
 * real @scx/solid writer in front of it, and a <view>, a <text> and a <text_input> an app's own code would set props on. A write goes through the same
 * setProp the compiled templates call, so a value is checked where the app sets it (D-61 Q5). Nothing is mocked.
 *
 * Ways it can fail, each with its own message: the site is not built (run `bun run web:build`), or the module cannot start.
 */

const HEADER_WRITE_CURSOR = 2;
const HEADER_STRING_CURSOR = 3;
const VIEWPORT = { width: 420, height: 400 } as const;
const PROBE_VALUES = [0.25, 0.75] as const;

export type Outcome = { readonly refused: boolean; readonly reason: string; readonly detail: string };

export type Scene = {
  /** Sets the prop or style entry the way an app does. Throws what the app's own call throws. */
  write(write: Write): void;
  /** Commits what the writer holds and lets the engine apply it. */
  settle(): Outcome;
  /** A hash of the tree dump after layout. */
  treeHash(): string;
  /** The op buffer's write cursor and string cursor: what the writer has put in the batch so far. */
  cursor(): readonly [number, number];
  /** Writes a known good value and settles; true when it went in and the engine took it. */
  probe(): boolean;
  /** The first batch the engine refused, if any. */
  refusal(): Outcome | undefined;
  dispose(): void;
};

async function loadFactory(): Promise<CreateScx> {
  const module: { default: CreateScx } = await import(pathToFileURL(join(resolve(SITE), "scx.js")).href);

  return module.default;
}

let factory: Promise<CreateScx> | undefined;

export function sharedFactory(): Promise<CreateScx> {
  factory ??= loadFactory();

  return factory;
}

const fonts = new Map<string, Uint8Array>();

export async function fontBytes(site: string, file: string): Promise<Uint8Array> {
  const known = fonts.get(file);

  if (known !== undefined) return known;
  const bytes = new Uint8Array(await Bun.file(join(site, "fonts", file)).arrayBuffer());

  fonts.set(file, bytes);

  return bytes;
}

function outcomeOf(status: { readonly reason: string; readonly detail: string }): Outcome {
  return { refused: status.reason !== "none", reason: status.reason, detail: status.detail };
}

/** A fresh engine with one view under the window root, holding one element of each type. */
export async function openScene(): Promise<Scene> {
  const create = await sharedFactory();
  const site = resolve(SITE);
  const module = await create({ locateFile: (file: string) => join(site, file) });
  const engine = new WasmEngine(module);
  const config = appConfig("hello-solid");

  for (const font of config.fonts) engine.addFont(await fontBytes(site, font.file), font.weight);
  engine.create(config.opWords, config.stringBytes, config.atlasSide, config.clear, false, VIEWPORT.width, VIEWPORT.height);
  engine.setViewport(VIEWPORT.width, VIEWPORT.height, 1);
  const host = engine.host();
  const elements = new Map<ElementName, SceneNode>();

  const dispose = render(() => {
    const holder = createElement("view");

    for (const name of ELEMENT_NAMES) {
      const made = createElement(name);

      elements.set(name, made);
      insertNode(holder, made);
    }

    return holder;
  }, host);

  const element = elements.get("view");

  if (element === undefined) throw new Error("render() did not create the elements");
  let probes = 0;

  const settle = (): Outcome => {
    commitPending();

    return outcomeOf(engine.apply());
  };

  const scene: Scene = {
    write(write) {
      const target = elements.get(write.on ?? "view") ?? element;

      if (write.element) {
        setProp(target, write.key, write.value);
      } else {
        setProp(target, "style", { [write.key]: write.value });
      }
    },
    settle,
    treeHash() {
      engine.layout();

      return Bun.hash(engine.dump()).toString(16);
    },
    cursor() {
      const words = opsView(host.buffers());

      return [words[HEADER_WRITE_CURSOR] ?? 0, words[HEADER_STRING_CURSOR] ?? 0];
    },
    probe() {
      const before = scene.cursor();

      probes += 1;
      setProp(element, "style", { opacity: PROBE_VALUES[probes % PROBE_VALUES.length] ?? 1 });
      const after = scene.cursor();

      return after[0] > before[0] && !settle().refused;
    },
    refusal() {
      const refusal = engine.refusal();

      return refusal === undefined ? undefined : outcomeOf(refusal);
    },
    dispose,
  };

  settle();

  return scene;
}
