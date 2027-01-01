import type { AppSpec } from "../gen/spec.ts";

/**
 * Pin of a failure of instances-match-tree at nightly seed 20270101: a text drawn at 0.875 px has a glyph 0.09 px below the bound the
 * model had, which left no room for the 1 px size glyphs are rendered at or for whole pixels. An error of the model
 * (tools/ref/tree-model.ts), not of the engine.
 */
export const SMALL_TEXT_PAST_ITS_BOX: AppSpec = {
  nodes: [
    { parent: -1, kind: "View", style: [{ key: "fill", value: "#d03030" }] },
    {
      parent: 0,
      kind: "View",
      style: [
        { key: "fill", value: "#d03030" },
        { key: "minHeight", value: 14 },
        { key: "absolute", value: [-1000, -1000] },
        { key: "scaleXy", value: [-1000, 0.0625] },
      ],
    },
    { parent: 1, kind: "Text", text: "a", style: [{ key: "fill", value: "#d03030" }, { key: "minHeight", value: 14 }, { key: "textColor", value: "#ffffff" }] },
  ],
};
