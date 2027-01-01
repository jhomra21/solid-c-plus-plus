import { diagnosticAtIndex } from "../shared/nodes.ts";
import { isRepoFile } from "../shared/repo-path.ts";
import { lineOfIndex } from "../shared/lines.ts";
import { hasPerfComment } from "../shared/perf-comment.ts";
import { stdUses } from "../shared/std-uses.ts";

import type { CppRule, Diagnostic, SourceFile } from "../shared/types.ts";

const RULE = "require-perf-comment-for-hot-path-types";

/**
 * Files that run per frame, per op or per glyph (D-58 E). The layout, op-apply and paint code of the tree, the renderer and its
 * frame-slot upload, and the font engine, its text cache and the glyph atlas. A new hot-path file is added here.
 */
export const HOT_PATH_FILES: readonly string[] = [
  "engine/tree/src/layout.cc",
  "engine/tree/src/decoder.cc",
  "engine/tree/src/document.cc",
  "engine/tree/include/scx/tree/document.h",
  "engine/tree/src/op_buffer.cc",
  "engine/tree/src/paint.cc",
  "engine/tree/src/tree.cc",
  "engine/gpu/src/renderer.cc",
  "engine/gpu/src/frame_slots.cc",
  "engine/gpu/src/frame_slots.h",
  "engine/gpu/src/pipelines.cc",
  "engine/text/src/font_engine.cc",
  "engine/text/src/text_cache.cc",
  "engine/text/src/text_cache.h",
  "engine/text/src/layout_cache.cc",
  "engine/text/src/layout_cache.h",
  "engine/text/src/layouter.h",
  "engine/text/src/paragraph.cc",
  "engine/text/src/shape.cc",
  "engine/text/src/shape.h",
  "engine/text/src/atlas.cc",
  "engine/text/src/atlas.h",
];

/** Containers that allocate a node per element, and type-erased or shared-ownership wrappers with an indirect call or a reference count. */
const COSTLY_TYPES = ["list", "map", "set", "function", "shared_ptr", "make_shared", "allocate_shared"];

function check(file: SourceFile): Diagnostic[] {
  if (!HOT_PATH_FILES.some((target) => isRepoFile(file.path, target))) return [];

  return stdUses(file, COSTLY_TYPES)
    .filter((use) => !hasPerfComment(file, lineOfIndex(file, use.index)))
    .map((use) =>
      diagnosticAtIndex(
        file,
        RULE,
        use.index,
        `\`std::${use.name}\` in a hot-path file needs a \`// PERF:\` comment, on this line or just above it, that says why it is not a flat container or a plain pointer (D-58 E).`,
      ),
    );
}

/** D-58 rule E. Same shape as the `SAFETY:` rule. */
export const requirePerfCommentForHotPathTypesRule: CppRule = { name: RULE, check };
