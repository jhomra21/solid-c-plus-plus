import { diagnosticAt } from "../shared/nodes.ts";

import type { CppRule, Diagnostic, SourceFile } from "../shared/types.ts";

const RULE = "restrict-layer-includes";

type Layer = {
  /** From the repository root, with a slash at its end. */
  readonly directory: string;
  /** Directories and headers of the engine it may include. A header next to the file has no slash and is always allowed. */
  readonly allowed: readonly string[];
  readonly reason: string;
};

export const PURE_LAYERS: readonly Layer[] = [
  {
    directory: "engine/edit/",
    allowed: ["scx/edit/", "scx/core/", "scx/text/limits.h", "scx/text/paragraph.h", "scx/text/segment.h"],
    reason: "the edit model knows no tree, platform, GPU or font engine (plans/phase-3-design.md, 4.5.2)",
  },
];

/** `<vector>`, and not `<windows.h>` or `<dawn/webgpu.h>`. */
const STANDARD_HEADER = /^<[a-z_]+>$/u;

function isAllowed(path: string, layer: Layer): boolean {
  if (STANDARD_HEADER.test(path)) return true;
  const name = path.slice(1, -1);

  if (name.split(/[\\/]/u).includes("..")) return false;

  return (path.startsWith('"') && !name.includes("/")) || layer.allowed.some((each) => (each.endsWith("/") ? name.startsWith(each) : name === each));
}

function check(file: SourceFile): Diagnostic[] {
  const path = `/${file.path.replaceAll("\\", "/")}`;
  const layer = PURE_LAYERS.find(({ directory }) => path.includes(`/${directory}`));

  if (layer === undefined) return [];

  return file.nodes
    .filter((node) => node.kind() === "preproc_include")
    .flatMap((node) => {
      const included = node.field("path")?.text() ?? "";

      return isAllowed(included, layer) ? [] : [diagnosticAt(RULE, node, `${included} may not be included in ${layer.directory}: ${layer.reason}. It may include the standard library, its own headers and ${layer.allowed.join(", ")}.`)];
    });
}

/** Layers that must stay usable without the ones above them. */
export const restrictLayerIncludesRule: CppRule = { name: RULE, check };
