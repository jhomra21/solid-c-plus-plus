import { codeText } from "../shared/code-text.ts";
import { lineOfIndex } from "../shared/lines.ts";
import { diagnosticAtIndex } from "../shared/nodes.ts";
import { hasPerfProfileComment } from "../shared/perf-comment.ts";

import type { CppRule, Diagnostic, SourceFile } from "../shared/types.ts";

const RULE = "require-perf-comment-for-branch-hint";

/** `[[likely]]`, `[[unlikely]]` (also `[[gnu::...]]` and `[[clang::...]]` spellings) and the compiler builtins. */
const BRANCH_HINT = /\[\[\s*(?:\w+\s*::\s*)?(?:un)?likely\s*\]\]|\b__builtin_expect(?:_with_probability)?\b|\b__builtin_unpredictable\b/gu;

function check(file: SourceFile): Diagnostic[] {
  return [...codeText(file).matchAll(BRANCH_HINT)].flatMap((match) =>
    hasPerfProfileComment(file, lineOfIndex(file, match.index))
      ? []
      : [
          diagnosticAtIndex(
            file,
            RULE,
            match.index,
            `Branch hint \`${match[0]}\` needs a \`// PERF:\` comment, on this line or just above it, that points to a profile (the word "profile" or a path under artifacts/) (D-58 G).`,
          ),
        ],
  );
}

/** D-58 rule G. */
export const requirePerfCommentForBranchHintRule: CppRule = { name: RULE, check };
