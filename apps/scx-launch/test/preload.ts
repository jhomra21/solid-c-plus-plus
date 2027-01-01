/** Applies the plant that SCX_PLANT_BUG names as Bun loads its file (apps/scx-launch/test/plants.ts). */
import { planted } from "./plants.ts";

if ((process.env["SCX_PLANT_BUG"] ?? "") !== "") {
  Bun.plugin({
    name: "scx-launch-plant",
    setup(build) {
      build.onLoad({ filter: /\.ts$/u }, async ({ path }) => ({ contents: planted(path, await Bun.file(path).text()), loader: "ts" }));
    },
  });
}
