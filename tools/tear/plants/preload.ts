import { plantNamed } from "./plants.ts";

/**
 * `bun test --preload tools/tear/plants/preload.ts` with SCX_PLANT_BUG=<name>: patches the plant's file as Bun loads it. Without the
 * variable it does nothing. A patch that matches no text, or more than one place, throws when the file loads, so a plant cannot
 * quietly stop applying.
 */

const name = Bun.env["SCX_PLANT_BUG"];

if (name !== undefined && name !== "") {
  const plant = plantNamed(name);

  Bun.plugin({
    name: "scx-plant",
    setup(build) {
      build.onLoad({ filter: /\.ts$/ }, async ({ path }) => {
        const source = await Bun.file(path).text();

        // onLoad must return a module, so a file that is not the plant's goes through as it is.
        if (!path.replaceAll("\\", "/").endsWith(plant.file)) return { contents: source, loader: "ts" };
        const places = source.split(plant.find).length - 1;

        if (places !== 1) throw new Error(`plant ${plant.name}: "${plant.find}" is in ${plant.file} ${places} times, not once`);

        return { contents: source.replace(plant.find, () => plant.replace), loader: "ts" };
      });
    },
  });
}
