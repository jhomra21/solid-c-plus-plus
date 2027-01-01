import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { keyName } from "../../ref/adapter.ts";
import { drawApp } from "../../ref/apps.ts";
import { genAppBundle } from "./bundle.ts";
import { CHECKS } from "./pixels.ts";

import type { Adapter } from "../../ref/adapter.ts";
import type { Drawn, Target } from "../../ref/apps.ts";
import type { AppSpec } from "../gen/spec.ts";

/**
 * What the rule `picture-equals-reference` draws with: one scx-app child per case with the engine's checks on, one cold snap that
 * writes the picture and the scene of the same frame. The adapter's key comes from a probe child of its own (rows R76 and R77 of
 * tools/ref/README.md): a plant run has the shader cache off, which writes no key.txt, so the probe draws without the plant.
 */

const PROBE_APP: AppSpec = { nodes: [{ parent: -1, kind: "View", style: [{ key: "fill", value: "#3050d0" }] }] };

export type Probe = { readonly adapter: Adapter; readonly cache: string; readonly close: () => void };

function target(cache: string, extra: Readonly<Record<string, string>> = {}): Target {
  return { backend: undefined, warp: false, slug: "tear", environment: { ...CHECKS, SCX_CACHE_DIR: cache, ...extra } };
}

export async function probeAdapter(): Promise<Probe> {
  const cache = mkdtempSync(join(tmpdir(), "scx-ref-probe-"));
  const honest = target(cache, { SCX_PLANT_BUG: "", SCX_SHADER_CACHE: "" });
  const { adapter } = await drawApp(PROBE_APP, 1, await genAppBundle(), honest, false);

  return { adapter, cache, close: () => rmSync(cache, { recursive: true, force: true }) };
}

/** Draws one case; a case drawn by another adapter than the probe's is an error. */
export async function drawCase(probe: Probe, spec: AppSpec, scale: number): Promise<Drawn & { readonly scene: Uint8Array }> {
  const drawn = await drawApp(spec, scale, await genAppBundle(), target(probe.cache), true);
  const { key, name } = drawn.adapter;

  if (keyName(key) !== keyName(probe.adapter.key) || name !== probe.adapter.name) throw new Error(`the case was drawn by ${name} (${keyName(key)}), the probe by ${probe.adapter.name}`);

  if (drawn.scene === undefined) throw new Error("the snap wrote no scene file");

  return { ...drawn, scene: drawn.scene };
}
