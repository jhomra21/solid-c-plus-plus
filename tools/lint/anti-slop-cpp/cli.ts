import { rules } from "./index.ts";
import { applyEdits } from "./shared/edits.ts";
import { parseSource } from "./shared/source.ts";

import type { CppRule, Diagnostic } from "./shared/types.ts";

/** Objective-C and Objective-C++ are not parsed by tree-sitter-cpp. clang-format and clang-tidy still cover them. */
const SKIPPED_EXTENSIONS = [".m", ".mm"];

type Options = {
  readonly fix: boolean;
  readonly ruleNames: readonly string[];
  readonly files: readonly string[];
};

function parseArguments(argv: readonly string[]): Options {
  const ruleNames: string[] = [];
  const files: string[] = [];
  let fix = false;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? "";

    if (argument === "--fix") fix = true;
    else if (argument === "--rule") ruleNames.push(argv[++index] ?? "");
    else files.push(argument);
  }

  return { fix, ruleNames, files };
}

function selectRules(names: readonly string[]): CppRule[] {
  if (names.length === 0) return [...rules];
  const unknown = names.filter((name) => !rules.some((rule) => rule.name === name));

  if (unknown.length > 0) throw new Error(`Unknown rule: ${unknown.join(", ")}`);

  return rules.filter((rule) => names.includes(rule.name));
}

function lint(path: string, text: string, selected: readonly CppRule[]): Diagnostic[] {
  const file = parseSource(path, text);

  return selected
    .flatMap((rule) => rule.check(file))
    .toSorted((left, right) => left.line - right.line || left.column - right.column);
}

function applyFixes(path: string, text: string, selected: readonly CppRule[]): string {
  const file = parseSource(path, text);
  const edits = selected.flatMap((rule) => rule.fix?.(file) ?? []);

  return applyEdits(text, edits);
}

function format(path: string, diagnostic: Diagnostic): string {
  return `${path}:${diagnostic.line}:${diagnostic.column}  anti-slop-cpp(${diagnostic.rule}): ${diagnostic.message}`;
}

async function processFile(path: string, options: Options, selected: readonly CppRule[]): Promise<Diagnostic[]> {
  const original = await Bun.file(path).text();

  if (!options.fix) return lint(path, original, selected);
  const fixed = applyFixes(path, original, selected);

  if (fixed !== original) await Bun.write(path, fixed);

  return lint(path, fixed, selected);
}

async function main(argv: readonly string[]): Promise<number> {
  const options = parseArguments(argv);
  const selected = selectRules(options.ruleNames);
  let failures = 0;

  for (const path of options.files) {
    if (SKIPPED_EXTENSIONS.some((extension) => path.endsWith(extension))) continue;
    const diagnostics = await processFile(path, options, selected);

    for (const diagnostic of diagnostics) console.log(format(path, diagnostic));
    failures += diagnostics.length;
  }

  return failures > 0 ? 1 : 0;
}

process.exitCode = await main(process.argv.slice(2)).catch((error: Error) => {
  console.error(error.message);

  return 2;
});
