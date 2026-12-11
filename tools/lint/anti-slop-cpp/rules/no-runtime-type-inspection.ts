import { namedCastsIn } from "../shared/casts.ts";
import { diagnosticAt } from "../shared/nodes.ts";

import type { CppRule, Diagnostic, SourceFile } from "../shared/types.ts";

const RULE = "no-runtime-type-inspection";

function describe(name: string): string {
  return `\`${name}\` inspects types at runtime. Dispatch on a domain value or a virtual function instead.`;
}

function typeidDiagnostics(file: SourceFile): Diagnostic[] {
  return file.nodes
    .filter((node) => node.kind() === "call_expression" && node.field("function")?.text() === "typeid")
    .map((node) => diagnosticAt(RULE, node, describe("typeid")));
}

function dynamicCastDiagnostics(file: SourceFile): Diagnostic[] {
  return namedCastsIn(file)
    .filter((cast) => cast.name === "dynamic_cast")
    .map((cast) => diagnosticAt(RULE, cast.node, describe("dynamic_cast")));
}

function check(file: SourceFile): Diagnostic[] {
  return [...typeidDiagnostics(file), ...dynamicCastDiagnostics(file)];
}

/** Port of `anti-slop/no-runtime-typeof`: no `typeid` and no `dynamic_cast`. */
export const noRuntimeTypeInspectionRule: CppRule = { name: RULE, check };
