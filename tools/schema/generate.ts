/**
 * Also generates the shorthand builder methods and cases, the TS shorthand table and Style type (schema/shorthands.json) and the tokens (schema/tokens.json).
 * Generates the C++ header (engine/tree/include/scx/tree/schema.h), the GPU instance header (engine/gpu/include/scx/gpu/instance.h, from schema/instance.json) and the TS module
 * (schema/generated/schema.ts) and the tree-dump JSON Schema (schema/generated/tree-dump.schema.json) from schema/props.json and schema/ops.json,
 * and the key tables (engine/core/include/scx/core/keys.h, schema/generated/keys.ts) from schema/keys.json.
 *
 *   bun tools/schema/generate.ts           write both files
 *   bun tools/schema/generate.ts --check   exit 1 when a checked-in file differs from the output
 *
 * SCX_SCHEMA_ROOT redirects the schema inputs and both outputs to another tree (the E2E test uses it).
 * The C++ output goes through clang-format (the pinned LLVM from tools/lint/llvm.ts), so the checked-in
 * file is exactly what lint expects.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { requireLlvmTool } from "../lint/llvm.ts";
import { renderCpp } from "./cpp.ts";
import { loadInstances, renderInstanceHeader } from "./instance.ts";
import { loadKeys, renderKeysCpp, renderKeysTs } from "./keys.ts";
import { loadSchema } from "./model.ts";
import { renderShorthandCases, renderShorthandsCpp } from "./shorthand-cpp.ts";
import { renderShorthandsTs, renderStyleTs } from "./shorthand-ts.ts";
import { loadShorthands } from "./shorthands.ts";
import { loadTokens, renderTokensCpp, renderTokensTs } from "./tokens.ts";
import { renderTs } from "./ts.ts";
import { renderTreeDumpSchema } from "./tree-dump.ts";

const ROOT = Bun.env["SCX_SCHEMA_ROOT"] ?? ".";
const CPP_PATH = join(ROOT, "engine/tree/include/scx/tree/schema.h");
const INSTANCE_PATH = join(ROOT, "engine/gpu/include/scx/gpu/instance.h");
const TS_PATH = join(ROOT, "schema/generated/schema.ts");
const TREE_DUMP_PATH = join(ROOT, "schema/generated/tree-dump.schema.json");
const SHORTHANDS_CPP_PATH = join(ROOT, "engine/tree/include/scx/tree/shorthands.inc");
const SHORTHANDS_TS_PATH = join(ROOT, "schema/generated/shorthands.ts");
const STYLE_PATH = join(ROOT, "packages/solid/src/style.ts");
const TOKENS_CPP_PATH = join(ROOT, "engine/core/include/scx/core/tokens.h");
const TOKENS_TS_PATH = join(ROOT, "packages/tokens/src/generated.ts");
const KEYS_CPP_PATH = join(ROOT, "engine/core/include/scx/core/keys.h");
const KEYS_TS_PATH = join(ROOT, "schema/generated/keys.ts");
const CASES_PATH = join(ROOT, "examples/shorthand-lab/cases.h");

async function formatCpp(source: string, name = "schema.h"): Promise<string> {
  const tool = await requireLlvmTool("clang-format");
  const child = Bun.spawn([tool, "--assume-filename=" + name, "--style=file:.clang-format"], { stdin: new Blob([source]), stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  if (code !== 0) throw new Error("clang-format failed on the generated header: " + err);

  return out;
}

/** Formats a class-body fragment by putting it in a struct, then takes the struct away again. */
async function formatMembers(source: string): Promise<string> {
  const lines = (await formatCpp("struct Members {\n" + source + "};\n")).split("\n");

  return lines.slice(1, lines.lastIndexOf("};")).join("\n") + "\n";
}

function readOrEmpty(path: string): string {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

async function main(): Promise<number> {
  const schema = loadSchema(ROOT);
  const shorthands = loadShorthands(ROOT, schema.props);
  const tokens = loadTokens(ROOT, schema.props, shorthands);
  const keys = loadKeys(ROOT);

  const outputs = [
    { path: CPP_PATH, content: await formatCpp(renderCpp(schema)) },
    { path: INSTANCE_PATH, content: await formatCpp(renderInstanceHeader(loadInstances(ROOT))) },
    { path: TS_PATH, content: renderTs(schema) },
    { path: TREE_DUMP_PATH, content: renderTreeDumpSchema(schema) },
    { path: SHORTHANDS_CPP_PATH, content: await formatMembers(renderShorthandsCpp(shorthands)) },
    { path: SHORTHANDS_TS_PATH, content: renderShorthandsTs(shorthands) },
    { path: STYLE_PATH, content: renderStyleTs(schema.props, shorthands) },
    { path: TOKENS_CPP_PATH, content: await formatCpp(renderTokensCpp(tokens), "tokens.h") },
    { path: TOKENS_TS_PATH, content: renderTokensTs(tokens) },
    { path: KEYS_CPP_PATH, content: await formatCpp(renderKeysCpp(keys), "keys.h") },
    { path: KEYS_TS_PATH, content: renderKeysTs(keys) },
    { path: CASES_PATH, content: await formatCpp(renderShorthandCases(shorthands), "cases.h") },
  ];

  const stale = outputs.filter((output) => readOrEmpty(output.path) !== output.content);

  if (process.argv.includes("--check")) {
    for (const output of stale) console.error("stale: " + output.path + " (run: bun run schema)");

    if (stale.length === 0) console.log("schema: generated files are up to date");

    return stale.length === 0 ? 0 : 1;
  }

  for (const output of stale) {
    mkdirSync(dirname(output.path), { recursive: true });
    writeFileSync(output.path, output.content);
    console.log("wrote " + output.path);
  }

  return 0;
}

process.exitCode = await main();
