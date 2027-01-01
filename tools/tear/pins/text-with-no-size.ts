import type { AppSpec } from "../gen/spec.ts";

/**
 * Pin of a failure of instances-match-tree at nightly seed 20261231: a text squashed until its size rounds to 0 in the font's 1/64 px
 * units still drew 1 px specks, because FreeType raises such a size to 1 px. The engine now draws no glyphs for it
 * (engine/text/src/font_engine.cc). The first text matters: a face that never had a size drew nothing.
 */
export const TEXT_WITH_NO_SIZE: AppSpec = {
  nodes: [
    { parent: -1, kind: "View", style: [{ key: "fill", value: "#101418" }] },
    { parent: 0, kind: "Text", text: "Wg", style: [] },
    { parent: 0, kind: "Text", text: "Wg", style: [{ key: "width", value: 100 }, { key: "scaleY", value: 0.0001 }] },
  ],
};
