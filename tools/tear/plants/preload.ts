import { applyPlant, sourcePlantOf } from "./plants.ts";

/**
 * `bun test --preload tools/tear/plants/preload.ts` with SCX_PLANT_BUG=<name>: patches the plant's file as Bun loads it. Without the
 * variable, or with the name of a native plant (the C++ ones are compiled in), it does nothing. A patch that matches no text, or more
 * than one place, throws when the file loads, so a plant cannot quietly stop applying.
 */

const plant = sourcePlantOf(Bun.env["SCX_PLANT_BUG"]);

if (plant !== undefined) {
  Bun.plugin({
    name: "scx-plant",
    setup(build) {
      build.onLoad({ filter: /\.ts$/ }, async ({ path }) => ({ contents: applyPlant(plant, path, await Bun.file(path).text()), loader: "ts" }));
    },
  });
}
