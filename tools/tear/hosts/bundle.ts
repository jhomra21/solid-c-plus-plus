import { join } from "node:path";

import { buildApp } from "../../../packages/solid/bundle.ts";
import { applyPlant, sourcePlantOf } from "../plants/plants.ts";

import type { SourcePlant } from "../plants/plants.ts";

/**
 * The gen-app bundle, built once per process from the sources (never from a file left on disk, so it cannot be stale), as one
 * standalone script: Solid, the renderer, the primitives and the interpreter. Both hosts run this one script. When
 * SCX_PLANT_BUG names a TypeScript plant, a Bun plugin patches the plant's file while Bun bundles, so the planted code is in the
 * app the hosts run and nothing on disk changes.
 *
 * Ways it can fail: the build fails (Bun's or Babel's report is the error).
 */

export const GEN_APP = join("tools", "tear", "app", "gen-app.tsx");

function plantPlugin(plant: SourcePlant): Bun.BunPlugin {
  return {
    name: "scx-plant",
    setup(build) {
      build.onLoad({ filter: /\.ts$/ }, async ({ path }) => ({ contents: applyPlant(plant, path, await Bun.file(path).text()), loader: "ts" }));
    },
  };
}

/** Builds any entry as a standalone script, with the named plant applied. */
export async function buildScript(entry: string, plantName: string | undefined): Promise<string> {
  const plant = sourcePlantOf(plantName);
  const built = await buildApp(entry, "standalone", plant === undefined ? [] : [plantPlugin(plant)]);

  return built.script.text();
}

let genApp: Promise<string> | undefined;

export const INPUT_APP = join("tools", "tear", "app", "input-app.tsx");

let inputApp: Promise<string> | undefined;

/** The bundle of the input and timer models (T3), built the same way. */
export function inputAppBundle(): Promise<string> {
  inputApp ??= buildScript(INPUT_APP, Bun.env["SCX_PLANT_BUG"]);

  return inputApp;
}

/** The interpreter bundle for this process (and its SCX_PLANT_BUG, if any). */
export function genAppBundle(): Promise<string> {
  genApp ??= buildScript(GEN_APP, Bun.env["SCX_PLANT_BUG"]);

  return genApp;
}
