import { listCppFiles } from "./files.ts";
import { antiSlopCppStep, buildFlagsStep, clangFormatStep, clangTidyStep, oxlintStep, wasmClangTidyStep } from "./steps.ts";

import type { Step, StepOutcome } from "./steps.ts";

type Options = { readonly fix: boolean; readonly only: "all" | "js" | "cpp" | "wasm" };

function parseOptions(argv: readonly string[]): Options {
  const fix = argv.includes("--fix");
  const index = argv.indexOf("--only");
  const only = index === -1 ? "all" : argv[index + 1];

  if (only !== "all" && only !== "js" && only !== "cpp" && only !== "wasm") throw new Error("--only expects js, cpp or wasm");

  return { fix, only };
}

function cppSteps(fix: boolean, files: readonly string[]): Step[] {
  const steps = [antiSlopCppStep(fix, files), clangFormatStep(fix, files)];

  return fix ? steps : [...steps, buildFlagsStep(), clangTidyStep(files), wasmClangTidyStep(files)];
}

async function buildSteps(options: Options): Promise<Step[]> {
  if (options.only === "wasm") return options.fix ? [] : [wasmClangTidyStep(await listCppFiles())];

  const js = options.only === "cpp" ? [] : [oxlintStep(options.fix)];

  if (options.only === "js") return js;

  return [...js, ...cppSteps(options.fix, await listCppFiles())];
}

async function runStep(step: Step): Promise<StepOutcome> {
  console.log(`\n==> ${step.name}`);

  try {
    const outcome = await step.run();

    if (outcome.detail !== "passed") console.log(outcome.detail);

    return outcome;
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : "unknown failure" };
  }
}

function printSummary(results: readonly { readonly name: string; readonly outcome: StepOutcome }[]): void {
  console.log("\nSummary");

  for (const { name, outcome } of results) {
    console.log(`  ${outcome.ok ? "PASS" : "FAIL"}  ${name}  (${outcome.detail.split("\n")[0]})`);
  }
}

async function main(): Promise<number> {
  const steps = await buildSteps(parseOptions(process.argv.slice(2)));
  const results: { name: string; outcome: StepOutcome }[] = [];

  for (const step of steps) results.push({ name: step.name, outcome: await runStep(step) });
  printSummary(results);

  return results.every(({ outcome }) => outcome.ok) ? 0 : 1;
}

process.exitCode = await main();
