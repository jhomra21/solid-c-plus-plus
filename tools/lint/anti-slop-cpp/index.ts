import { complexityRule } from "./rules/complexity.ts";
import { noAccumulateCopyRule } from "./rules/no-accumulate-copy.ts";
import { noChainedCastsRule } from "./rules/no-chained-casts.ts";
import { noInlineAssemblyRule } from "./rules/no-inline-assembly.ts";
import { noMockingFrameworkRule } from "./rules/no-mocking-framework.ts";
import { noRuntimeTypeInspectionRule } from "./rules/no-runtime-type-inspection.ts";
import { noUnknownTypesRule } from "./rules/no-unknown-types.ts";
import { requireReadableSpacingRule } from "./rules/require-readable-spacing.ts";
import { requirePerfCommentForBranchHintRule } from "./rules/require-perf-comment-for-branch-hint.ts";
import { requirePerfCommentForHotPathTypesRule } from "./rules/require-perf-comment-for-hot-path-types.ts";
import { requireSafetyCommentForCastRule } from "./rules/require-safety-comment-for-cast.ts";
import { requireSizeStaticAssertRule } from "./rules/require-size-static-assert.ts";
import { restrictConcurrencyPrimitivesRule } from "./rules/restrict-concurrency-primitives.ts";
import { restrictLayerIncludesRule } from "./rules/restrict-layer-includes.ts";

import type { CppRule } from "./shared/types.ts";

/** Every rule, in the order their diagnostics are reported for equal positions. */
export const rules: readonly CppRule[] = [
  complexityRule,
  requireReadableSpacingRule,
  requireSafetyCommentForCastRule,
  noChainedCastsRule,
  noUnknownTypesRule,
  noRuntimeTypeInspectionRule,
  noAccumulateCopyRule,
  noMockingFrameworkRule,
  noInlineAssemblyRule,
  requirePerfCommentForHotPathTypesRule,
  requirePerfCommentForBranchHintRule,
  restrictConcurrencyPrimitivesRule,
  requireSizeStaticAssertRule,
  restrictLayerIncludesRule,
];
