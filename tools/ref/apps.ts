/**
 * The children the measurements draw with: the generated apps of the corpus and the scenes of the example apps, each on the
 * adapter a run asked for.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gen, sample } from "@anomaly/tear/pbt";

import { BACKENDS, binary } from "../e2e/js.ts";
import { runExecutable } from "../e2e/examples.ts";
import { editedAppGen } from "../tear/gen/edit-gen.ts";
import { resolveSpec } from "../tear/gen/edits.ts";
import { paintAppGen } from "../tear/gen/paint-gen.ts";
import { SCHEMA_TABLES } from "../tear/gen/tables.ts";
import { genAppBundle } from "../tear/hosts/bundle.ts";
import { nextEdit, openNative } from "../tear/hosts/native.ts";
import { PIXEL_VIEWPORT } from "../tear/hosts/pixels.ts";
import { visible } from "../tear/props/visible.ts";
import { keyName, readAdapter } from "./adapter.ts";
import { sha256 } from "./corpus.ts";

import type { AppSpec } from "../tear/gen/spec.ts";
import type { Adapter } from "./adapter.ts";
import type { Picture } from "./compare.ts";

export const SEED = 1;
export const SCALES = [1, 1.5, 2] as const;
export const OUT = join("artifacts", "ref");

const TIMEOUT_MS = 55_000;

export type Target = { readonly backend: string | undefined; readonly warp: boolean; readonly environment: Readonly<Record<string, string>>; readonly slug: string };

export function target(backend: string | undefined, warp: boolean): Target {
  const windows = process.platform === "win32";
  const chosen = windows ? (backend ?? "d3d11") : backend;
  const slug = [chosen ?? "default", warp ? "warp" : "hardware"].join("-");
  const environment = { SCX_GPU_ADAPTER: warp ? "warp" : "", SCX_GPU_BACKEND: chosen ?? "", SCX_CACHE_DIR: join(OUT, "adapter-cache", slug) };

  return { backend: chosen, warp, environment, slug };
}

/** A run that asked for one adapter and got another (WARP in place of the hardware, D3D11 in place of D3D12) says nothing. */
export function assertAsked(asked: Target, adapter: Adapter): void {
  const software = adapter.key.kind === "software";

  if (software !== asked.warp) throw new Error(`asked for ${asked.warp ? "WARP" : "the hardware adapter"} and got ${keyName(adapter.key)} (${adapter.name})`);

  if (asked.backend !== undefined && adapter.key.backend !== asked.backend) throw new Error(`asked for ${asked.backend} and got ${adapter.key.backend}`);
}

export function corpusSpecs(count: number): AppSpec[] {
  const apps = gen.frequency<AppSpec>([[1, editedAppGen(SCHEMA_TABLES).map(visible)], [1, paintAppGen()]]);

  return sample(apps, { seed: SEED, count }).map((drawn) => drawn.value);
}

export const resolvedHash = (spec: AppSpec) => sha256(JSON.stringify(resolveSpec(spec).resolved));

export type Drawn = { readonly spec: string; readonly scale: number; readonly picture: Picture; readonly adapter: Adapter; /** The scene file of the frame `picture` shows, when it was asked for. */ readonly scene: Uint8Array | undefined };

/** The picture of one app after all its edits, drawn whole, by one scx-app child; with `withScene`, the scene file of that frame. */
export async function drawApp(spec: AppSpec, scale: number, bundle: string, asked: Target, withScene: boolean): Promise<Drawn> {
  const backend = BACKENDS[0];

  if (backend === undefined) throw new Error("no backend");
  const resolved = resolveSpec(spec).resolved;
  const host = await openNative(backend, bundle, spec, { size: PIXEL_VIEWPORT, scale, env: asked.environment });
  let picture: Picture;
  let scene: Uint8Array | undefined;

  try {
    for (let step = 0; step < resolved.edits.length; step += 1) await nextEdit(host);
    const raw = join(host.directory, "picture.rgba");
    const file = withScene ? join(host.directory, "scene.bin") : undefined;
    const { size, kept, damage } = await host.snap({ cold: true, raw, scene: file });
    const { errors } = await host.state();

    if (kept || damage === "incremental") throw new Error(`the cold snapshot did not paint everything (${damage}, kept ${kept})`);

    if (errors > 0) throw new Error(`the app reported ${errors} error(s)`);
    picture = { width: size[0], height: size[1], rgba: new Uint8Array(readFileSync(raw)) };
    scene = file === undefined ? undefined : new Uint8Array(readFileSync(file));
  } finally {
    await host.close();
  }

  return { spec: resolvedHash(spec), scale, picture, scene, adapter: readAdapter(host.stderrText(), asked.environment["SCX_CACHE_DIR"] ?? "") };
}

export type Drawing = { readonly jobs: number; readonly withScene: boolean };

/**
 * Draws every app, `jobs` at a time, at the three scales in turn, and hands each to `take` as it is done. Returns the adapter,
 * which must be the one asked for and the same for every app.
 */
export async function drawEach(specs: readonly AppSpec[], asked: Target, { jobs, withScene }: Drawing, take: (at: number, app: Drawn) => void): Promise<Adapter> {
  const bundle = await genAppBundle();
  let adapter: Adapter | undefined;
  let next = 0;
  let done = 0;

  const check = (drawn: Adapter) => {
    assertAsked(asked, drawn);
    adapter ??= drawn;

    if (keyName(drawn.key) !== keyName(adapter.key) || drawn.name !== adapter.name) throw new Error(`two adapters drew the corpus: ${adapter.name} and ${drawn.name}`);
  };

  // One shader cache per job: children that share one rewrite its key.txt while another reads it.
  const worker = async (job: number): Promise<void> => {
    const own = { ...asked, environment: { ...asked.environment, SCX_CACHE_DIR: join(asked.environment["SCX_CACHE_DIR"] ?? "", String(job)) } };

    while (next < specs.length) {
      const at = next;

      next += 1;
      const spec = specs[at];

      if (spec === undefined) return;

      try {
        const app = await drawApp(spec, SCALES[at % SCALES.length] ?? 1, bundle, own, withScene);

        check(app.adapter);
        take(at, app);
      } catch (thrown) {
        throw new Error(`app ${at}, spec ${JSON.stringify(spec)}`, { cause: thrown });
      }

      done += 1;

      if (done % 200 === 0) console.log(`${done} of ${specs.length} apps drawn`);
    }
  };

  await Promise.all(Array.from({ length: jobs }, (_, job) => worker(job)));

  if (adapter === undefined || done !== specs.length) throw new Error(`${done} of ${specs.length} apps were drawn`);

  return adapter;
}

export function blank(picture: Picture): boolean {
  const view = new Uint32Array(picture.rgba.buffer, picture.rgba.byteOffset, picture.rgba.length / 4);

  return view.every((pixel) => pixel === view[0]);
}

/** The sets `--scenes` knows, and the app that draws each. */
export const APPS = new Map([["paint-lab", "scx-paint-lab"], ["hello", "scx-hello"], ["cards", "scx-cards"]]);

/** An app's scene, by name; without one it is drawn as it starts. */
export type NamedScene = { readonly executable: string; readonly name: string; readonly args: readonly string[] };

export async function scenesOf(executable: string, asked: Target): Promise<NamedScene[]> {
  const run = await runExecutable(executable, ["--list-scenes"], asked.environment);

  if (run.code !== 0) throw new Error(`${executable} --list-scenes: exit ${run.code}: ${run.stderr}`);
  const names = run.stdout.split(/\r?\n/u).filter((line) => line !== "");

  if (names.length === 0) return [{ executable, name: "default", args: [] }];

  return names.map((name) => ({ executable, name, args: ["--scene", name] }));
}

type Reply = { readonly type: string; readonly size?: readonly [number, number] };

export type Shot = { readonly picture: Picture; readonly scene: Uint8Array; readonly adapter: Adapter };

/** One child, one snap: the pixels and the scene file of the same frame, in a directory of their own. */
export async function shoot({ executable, name, args }: NamedScene, scale: number, asked: Target): Promise<Shot> {
  const directory = mkdtempSync(join(tmpdir(), "scx-ref-"));
  const raw = join(directory, "picture.rgba");
  const file = join(directory, "scene.bin");

  try {
    const step = `${JSON.stringify({ step: "snap", cold: true, raw, scene: file })}\n`;
    const child = Bun.spawn([binary(executable), "--drive", ...args, "--scale", String(scale)], { stdin: Buffer.from(step), stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_DAMAGE_CHECK: "1", ...asked.environment }, timeout: TIMEOUT_MS });
    const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
    // SAFETY: --drive prints one JSON object per line (engine/scx/src/drive.cc); only its type and size are read.
    const replies = stdout.split(/\r?\n/u).filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as Reply);
    const size = replies.find((reply) => reply.type === "snap")?.size;

    if (code !== 0 || size === undefined) throw new Error(`${name} x${scale}: exit ${code}: ${stdout} ${stderr}`);
    const picture = { width: size[0], height: size[1], rgba: new Uint8Array(readFileSync(raw)) };

    return { picture, scene: new Uint8Array(readFileSync(file)), adapter: readAdapter(stderr, asked.environment["SCX_CACHE_DIR"] ?? "") };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
