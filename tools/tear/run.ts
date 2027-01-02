import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";

import { sidesAvailable } from "./hosts/observe.ts";
import { printInputApp } from "./gen/input-spec.ts";
import { MODEL_RULES, PLANTS, isNative } from "./plants/plants.ts";

import type { InputSpec } from "./gen/input-spec.ts";

import type { Plant } from "./plants/plants.ts";

/**
 * The only entry for the tear scripts: `bun tools/tear/run.ts <tear | models | props | props-trees | props-pictures | props-instances | props-text | plant | plant-props | plant-text | plant-ref | plant-instances | plant-models | plant-reload | plant-services | plant-edit | nightly>` (package.json: test:tear, test:props,
 * test:tear:plant, test:tear:nightly). It fails on every exit code but 0: tear's 1 is a failure it found, its 2 is "nothing ran
 * (inconclusive)" and its 3 is a usage or setup error, and none of them may read as a pass in CI.
 *
 * Ways it can fail, each with its own message:
 *  1. `bunx --bun tear` is missing or is not 0.4.0 (the launcher, the pin).
 *  2. A command ends with a code other than 0 (named with the code and what tear means by it).
 *  3. A plant run does not fail with the rule's name, gives no replay token, does not fail again on replay with the same error, or
 *     the token passes without the plant.
 *  4. A test has no plant.
 *  5. SCX_PLANT_BUG is set for a run that is not a plant run.
 *  6. SCX_REF_REPORT_UNTIL (the report week of the rule `picture-equals-reference` on hosted macOS) is set on another system, or
 *     is no date. Until that day its rule and its plants report a failure as a warning; after it they gate.
 */

const TEAR_VERSION = "0.4.0";
const ARTIFACTS = join("artifacts", "tear", "t1");
const PROPS_DIRECTORY = join("tools", "tear", "props");

/** Plain TypeScript with no host, so the nightly run checks it on every OS (apps/scx-launch/README.md). */
const LAUNCH_RULES = "./apps/scx-launch/test/core.prop.test.ts";

/**
 * How many test files or plants run at once. Each case already runs in its own processes (the native hosts) or engine (WASM), and the
 * files and plants share nothing but the machine, so they run side by side; one core is left for the hosts they start.
 */
const PARALLEL = Math.max(1, Math.min(4, availableParallelism() - 1));

/** Runs `work` on every item, at most `limit` at a time. */
async function inPool<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;

  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next];

      next += 1;

      if (item !== undefined) await work(item);
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** The shrunk app of a plant may have at most this many nodes (T1 row [plants-shrink-small]). */
const MAX_SHRUNK_NODES = 5;

const CODE_MEANING: ReadonlyMap<number, string> = new Map([
  [1, "a failure was found"],
  [2, "inconclusive: nothing ran or it could not decide"],
  [3, "a usage or setup error"],
]);

type Finished = { readonly code: number; readonly output: string };

async function spawnAndRead(command: readonly string[], env: Readonly<Record<string, string>>): Promise<Finished> {
  const process_ = Bun.spawn([...command], { env: { ...Bun.env, ...env }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(process_.stdout).text(), new Response(process_.stderr).text(), process_.exited]);

  return { code, output: stdout + stderr };
}

async function run(command: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<Finished> {
  const finished = await spawnAndRead(command, env);

  process.stdout.write(finished.output);

  return finished;
}

function fail(message: string): never {
  console.error(`tear: ${message}`);

  return process.exit(1);
}

async function expectZero(command: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<Finished> {
  const finished = await run(command, env);

  if (finished.code !== 0) {
    const meaning = CODE_MEANING.get(finished.code) ?? "unexpected";

    fail(`${command.join(" ")} ended with code ${finished.code} (${meaning}); only 0 passes`);
  }

  return finished;
}

/** A plant run keeps no compiled shader, so a planted one is never served to an honest run or the other way round. */
function plantEnvironment(plant: Plant) {
  return { SCX_PLANT_BUG: plant.name, SCX_SHADER_CACHE: "off" };
}

function modelFiles(): readonly string[] {
  const directory = join("tools", "tear", "models");

  if (!existsSync(directory)) return [];

  return readdirSync(directory)
    .filter((file) => file.endsWith(".tear.ts"))
    .map((file) => join(directory, file));
}

async function tearStep(): Promise<void> {
  const version = await expectZero(["bunx", "--bun", "tear", "--version"]);

  if (!version.output.includes(TEAR_VERSION)) fail(`bunx --bun tear is not ${TEAR_VERSION}: ${version.output.trim()}`);
  await timed("tear gen tests", () => expectZero([process.execPath, "test", join("tools", "tear", "gen")]));
}

/** The models with no host but the native ones: a job that has no native build leaves them out. */
const NATIVE_MODELS = ["reload.tear.ts", "services.tear.ts"];

function runnableModels(): readonly string[] {
  return modelFiles().filter((file) => sidesAvailable().native.length > 0 || !NATIVE_MODELS.some((name) => file.endsWith(name)));
}

/** The model tests, one `tear test` each (the CI's `models` part). */
async function modelsStep(): Promise<void> {
  const models = runnableModels();

  const strayBefore = strayApps();

  // One `tear test` per model, so each one's time is printed ([budget-t3]); the models run side by side.
  await inPool(models, PARALLEL, async (model) => {
    await timed(`model ${model}`, () => expectZero(["bunx", "--bun", "tear", "test", model, "--runs", "50", "--seed", "1"]));
  });
  const strayAfter = strayApps();

  if (strayAfter > strayBefore) fail(`the models left ${strayAfter - strayBefore} process(es) of ${PROGRAMS.join(" or ")} running [no-strays-model]`);
}

const stepTimes: Record<string, number> = {};

/** What the models start. */
const PROGRAMS = ["scx-app", "scx-services-model", "scx-edit-cli"];

/** How many processes of those programs run now. */
function strayApps(): number {
  const running = PROGRAMS.map((name) => {
    // pgrep compares at most the 15 letters that macOS keeps of a name, so it looks at the command line.
    const listing = process.platform === "win32" ? Bun.spawnSync(["tasklist", "/FI", `IMAGENAME eq ${name}.exe`, "/FO", "CSV", "/NH"]) : Bun.spawnSync(["pgrep", "-f", `/bin/${name} `]);

    return listing.stdout.toString().split("\n").filter((line) => line.includes(name) || /^\d+$/u.test(line.trim())).length;
  });

  return running.reduce((sum, count) => sum + count, 0);
}

/** Runs one part of a step and prints and keeps how long it took ([step-times]). */
async function timed<T>(name: string, body: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const result = await body();
  const seconds = (performance.now() - started) / 1000;

  stepTimes[name] = seconds;
  console.log(`tear step "${name}": ${seconds.toFixed(1)} s`);

  return result;
}

/** The rule files that read pictures. CI runs them in one job and every other file in another, so each job has room under its limit. */
const REFERENCE_FILE = "reference.prop.test.ts";

const TREE_FILE = "tree.prop.test.ts";

/** The rules over generated texts, which are a step of their own, and so are their plants. */
const TEXT_FILE = "text-layout.prop.test.ts";

const PICTURE_FILES: ReadonlySet<string> = new Set(["metamorphic.prop.test.ts", "pixels.prop.test.ts", REFERENCE_FILE]);

/** The last day the reference rule only reports (the workflow names it, for hosted macOS), or undefined when it gates. */
function reportUntil(): string | undefined {
  const until = Bun.env["SCX_REF_REPORT_UNTIL"];

  if (until === undefined || until === "") return undefined;

  if (process.platform !== "darwin") fail(`SCX_REF_REPORT_UNTIL is for hosted macOS only, not ${process.platform}`);

  if (!/^\d{4}-\d{2}-\d{2}$/u.test(until) || Number.isNaN(Date.parse(until))) fail(`SCX_REF_REPORT_UNTIL=${until} is not a date`);

  return new Date().toISOString().slice(0, 10) <= until ? until : undefined;
}

/** Runs the command; its failure is a warning on the run's page, not a failure, until the report week ends. */
async function reportOnly(command: readonly string[], env: Readonly<Record<string, string>>, until: string): Promise<void> {
  const finished = await run(command, { ...env, SCX_REF_REPORT_UNTIL: "" });

  if (finished.code !== 0) console.log(`::warning title=picture-equals-reference (reports until ${until}, then gates)::${command.join(" ")} ended with code ${finished.code}`);
}

/** The parts CI runs the rule files in; `all` is every file. */
type PropSet = "all" | "pictures" | "trees" | "instances" | "text";

function propSetOf(file: string): PropSet {
  if (file === TREE_FILE) return "instances";

  if (file === TEXT_FILE) return "text";

  return PICTURE_FILES.has(file) ? "pictures" : "trees";
}

function propFiles(set: PropSet): readonly string[] {
  return readdirSync(PROPS_DIRECTORY)
    .filter((name) => name.endsWith(".prop.test.ts"))
    .filter((name) => set === "all" || propSetOf(name) === set)
    .map((name) => `./${join(PROPS_DIRECTORY, name)}`);
}

/** Each rule file in its own `bun test`, several at once; each file's output is printed whole when it ends. */
async function propsStep(env: Readonly<Record<string, string>>, set: PropSet = "all"): Promise<void> {
  await timed(`rules (bun test tools/tear/props, ${PARALLEL} files at a time)`, () =>
    inPool(propFiles(set), PARALLEL, async (file) => {
      const until = file.endsWith(REFERENCE_FILE) ? reportUntil() : undefined;
      const command = [process.execPath, "test", file];

      await timed(`rules ${file}`, async () => {
        if (until === undefined) await expectZero(command, env);
        else await reportOnly(command, env, until);
      });
    }),
  );

  if (set === "all" || set === "trees") await timed("cost per case", () => expectZero([process.execPath, join("tools", "tear", "cost.ts")]));
}

/** The nightly run also prints 50 apps and checks that each builds the tree its interpreter builds ([printed-equals-interpreter]). */
async function printedStep(seed: string): Promise<void> {
  await timed("printed apps equal the interpreter", () =>
    expectZero([process.execPath, join("tools", "tear", "printed-check.ts"), "batch", "50", seed, join(ARTIFACTS, "printed-nightly")]),
  );
}

function nightlySeed(): string {
  const today = new Date();

  return String(today.getUTCFullYear() * 10_000 + (today.getUTCMonth() + 1) * 100 + today.getUTCDate());
}

function ruleTitles(): readonly string[] {
  const titles: string[] = [];

  for (const file of readdirSync(PROPS_DIRECTORY).filter((name) => name.endsWith(".prop.test.ts"))) {
    for (const match of readFileSync(join(PROPS_DIRECTORY, file), "utf8").matchAll(/propTest\(\s*"([a-z0-9-]+)"/gu)) {
      if (match[1] !== undefined) titles.push(match[1]);
    }
  }

  const modelSource = ["input-checks.ts", "reload-checks.ts", "service-checks.ts", "edit-checks.ts"].map((file) => readFileSync(join("tools", "tear", "gen", file), "utf8")).join("\n");

  for (const name of MODEL_RULES) {
    if (!modelSource.includes(`"${name}"`)) fail(`MODEL_RULES names "${name}", which the model does not assert`);
    titles.push(name);
  }

  return titles;
}

function isModel(plant: Plant): boolean {
  return plant.test.endsWith(".tear.ts");
}

function modelCommand(plant: Plant, extra: readonly string[]): readonly string[] {
  return ["bunx", "--bun", "tear", "test", plant.test, "--json", ...extra];
}

type ModelReport = {
  readonly failure?: {
    readonly kind: { readonly kind: string; readonly name?: string; readonly message?: string };
    readonly replayToken: string;
    readonly steps: readonly { readonly step: { readonly op: string }; readonly state?: { readonly spec?: InputSpec; readonly b?: InputSpec | null }; readonly events?: readonly { readonly name: string; readonly data: unknown }[] }[];
  };
  readonly testId: string;
};

function reportOf(plant: Plant, output: string): ModelReport {
  const start = output.indexOf("{");

  if (start < 0) fail(`plant ${plant.name}: tear printed no JSON report\n${output}`);

  // SAFETY: `tear test --json` prints its report as one JSON object (tear 0.4.0).
  return JSON.parse(output.slice(start)) as ModelReport;
}

type Found = NonNullable<ModelReport["failure"]>;

/** The token fails the same way (same assertion, same message) and passes without the plant. */
async function proveReplay(plant: Plant, report: ModelReport, found: Found): Promise<Found> {
  const env = plantEnvironment(plant);
  const replayArgs = ["--test", report.testId, "--replay", found.replayToken];
  const replayed = await spawnAndRead(modelCommand(plant, replayArgs), env);
  const again = reportOf(plant, replayed.output).failure;

  if (replayed.code !== 1 || again?.kind.name !== plant.rule || again.kind.message !== found.kind.message) fail(`plant ${plant.name}: the token did not fail the same way (code ${replayed.code}): ${again?.kind.message}`);
  const fixed = await spawnAndRead(modelCommand(plant, replayArgs), {});

  if (fixed.code !== 0) fail(`plant ${plant.name}: the token fails without the plant (code ${fixed.code})\n${fixed.output.slice(0, 2000)}`);

  return again;
}

/** The shrunk app (and the app it was reloaded into) as source with a tsconfig, type-checked; returns the lines to print. */
async function writePrinted(plant: Plant, directory: string, spec: InputSpec, second: InputSpec | undefined): Promise<readonly string[]> {
  const files: readonly (readonly [string, InputSpec])[] = second === undefined ? [["app.tsx", spec]] : [["app.tsx", spec], ["app-b.tsx", second]];

  for (const [name, each] of files) writeFileSync(join(directory, name), printInputApp(each));
  writeFileSync(join(directory, "tsconfig.json"), `${JSON.stringify({ extends: "../../../../../tsconfig.json", include: files.map(([name]) => name) })}\n`);
  const typed = await spawnAndRead(["bunx", "--bun", "tsc", "-p", directory], {});

  if (typed.code !== 0) fail(`plant ${plant.name}: the printed app does not type-check\n${typed.output}`);

  return files.flatMap(([name, each]) => [`  printed app ${name} (${each.nodes.length} nodes, type-checks), ${join(directory, name)}:`, readFileSync(join(directory, name), "utf8").trimEnd().replaceAll(/^/gmu, "    ")]);
}

/** The shrunk app as source, its script.json and a tsconfig, type-checked; returns the lines to print. */
async function printShrunk(plant: Plant, found: Found): Promise<readonly string[]> {
  const directory = join(ARTIFACTS, "printed", plant.name);
  const steps = found.steps;
  const spec = steps.find((each) => each.state?.spec !== undefined)?.state?.spec;
  const second = steps.find((each) => each.state?.b != null)?.state?.b ?? undefined;
  const actions = steps.map((each) => each.step);
  const script = steps.flatMap((each) => each.events?.filter((event) => event.name === "script").map((event) => event.data) ?? []);
  const log: string[] = [`plant ${plant.name}: ${plant.rule} failed with "${found.kind.message?.split("\n")[0] ?? ""}"`, `  shrunk to ${steps.length} steps: ${JSON.stringify(actions)}`];

  if (spec === undefined) return log;
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "script.json"), `${JSON.stringify({ actions, steps: script }, null, 2)}\n`);
  const shown = await writePrinted(plant, directory, spec, second);

  return [
    ...log,
    ...shown,
    `  host script steps: ${JSON.stringify(script)}`,
  ];
}

/** A plant of a model test: the assertion fails by its name, the token fails the same way, and passes without the plant; the shrunk app and actions are printed. */
async function proveModelPlant(plant: Plant): Promise<void> {
  const env = plantEnvironment(plant);
  const run = await spawnAndRead(modelCommand(plant, ["--runs", "50", "--seed", "1", "--out", join(ARTIFACTS, `model-${plant.name}.json`)]), env);
  const report = reportOf(plant, run.output);
  const found = report.failure;

  if (run.code !== 1 || found === undefined) fail(`plant ${plant.name}: the run ended with code ${run.code}, not 1 (a failure found)\n${run.output.slice(0, 3000)}`);

  if (found.kind.name !== plant.rule) fail(`plant ${plant.name}: the failure is ${found.kind.name}, not the assertion ${plant.rule}: ${found.kind.message}`);

  if (plant.part !== undefined && !(found.kind.message ?? "").startsWith(`[${plant.part}]`)) fail(`plant ${plant.name}: the failure is not the part ${plant.part}: ${found.kind.message}`);

  if (!found.replayToken.startsWith("tpbt1_")) fail(`plant ${plant.name}: no tpbt1_ replay token: ${found.replayToken}`);
  const again = await proveReplay(plant, report, found);
  const lines = await printShrunk(plant, again);

  console.log([...lines, `  replay: tear test ${plant.test} --test ${report.testId} --replay ${found.replayToken} (failed the same way; passes without the plant)`].join("\n"));
}

function plantCommand(plant: Plant): readonly string[] {
  return [process.execPath, "test", "--preload", "./tools/tear/plants/preload.ts", `./${plant.test}`, "-t", `${plant.rule}$`];
}

function firstError(output: string): string {
  // An .example that fails says "Explicit example #N failed: " first; the rule's own message follows.
  return (/^\s*Error:\s+(.*)$/mu.exec(output)?.[1] ?? "").replace(/^Explicit example #\d+ failed: /u, "");
}

function tokenOf(output: string): string {
  return /PBT_REPLAY=(tpbt2_\S+)/u.exec(output)?.[1] ?? "";
}

function counterexampleOf(output: string): string {
  return /Minimal counterexample:\n([\s\S]*?)\n\n/u.exec(output)?.[1]?.trim() ?? "";
}

function shrunkNodes(output: string): number {
  return Number(/^\s*nodes: (\d+)$/mu.exec(output)?.[1] ?? Number.NaN);
}

/** The shrunk spec of a mount-rule failure, printed as the app it is, checked to equal the interpreter's tree, and type-checked. */
async function showShrunkApp(plant: Plant, output: string, log: string[]): Promise<void> {
  const nodes = shrunkNodes(output);
  const specJson = /^\s*spec-json: (\{.*\})$/mu.exec(output)?.[1];

  if (specJson === undefined) return;

  if (!(nodes <= MAX_SHRUNK_NODES)) fail(`plant ${plant.name}: the shrunk app has ${nodes} nodes, more than ${MAX_SHRUNK_NODES}\n${output}`);
  const directory = join(ARTIFACTS, "printed", plant.name);

  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "spec.json"), specJson);
  // SAFETY: the line is the JSON of an AppSpec that the rule itself wrote.
  log.push(`  shrunk app (${nodes} nodes), ${join(directory, "app.tsx")}:`);
  const checked = await spawnAndRead([process.execPath, join("tools", "tear", "printed-check.ts"), "spec", join(directory, "spec.json"), directory], {});

  if (checked.code !== 0) fail(`plant ${plant.name}: printed-equals-interpreter failed\n${checked.output}`);
  log.push(readFileSync(join(directory, "app.tsx"), "utf8").trimEnd().replaceAll(/^/gmu, "    "));
  log.push(`  ${checked.output.trim()}`);
  writeFileSync(join(directory, "tsconfig.json"), `${JSON.stringify({ extends: "../../../../../tsconfig.json", include: ["app.tsx"] })}\n`);
  const typed = await spawnAndRead(["bunx", "--bun", "tsc", "-p", directory], {});

  if (typed.code !== 0) fail(`plant ${plant.name}: the printed app does not type-check [printed-typechecks]\n${typed.output}`);
  log.push("  printed app type-checks");
}

/** The replay command of each rule that keeps files, by its file: the script and the two files it reads from the kept folder. */
const REPLAYS = [
  { test: REFERENCE_FILE, script: "replay.ts", files: ["scene.bin", "gpu.rgba"] },
  { test: TREE_FILE, script: "tree-check.ts", files: ["tree.json", "scene.bin"] },
];

/** A failure that names a folder of kept files replays from them alone, with no app and no GPU. */
async function proveKeptFiles(plant: Plant, output: string, error: string, log: string[]): Promise<void> {
  const folder = /^\s*kept: (.+?)\r?$/mu.exec(output)?.[1];
  const replay = REPLAYS.find((each) => plant.test.endsWith(each.test));

  if (replay === undefined) return;

  if (folder === undefined) fail(`plant ${plant.name}: the failure names no folder of kept files`);

  const command = [process.execPath, join("tools", "ref", replay.script), ...replay.files.map((name) => join(folder, name))];
  const { code, output: said } = await spawnAndRead(command, {});

  if (code !== 1 || said.split(/\r?\n/u)[0] !== error) fail(`plant ${plant.name}: the kept files do not replay the failure (code ${code}): ${said}`);
  log.push(`  replayed from the kept files alone: bun tools/ref/${replay.script} ${command.slice(2).join(" ")}`);
}

/** A plant whose rule reads the native hosts is skipped on a job with no native build (only ubuntu may have none). */
function skippedHere(plant: Plant): boolean {
  if (!(isNative(plant) || plant.needsNative === true) || sidesAvailable().native.length > 0) return false;

  if (process.platform !== "linux") fail(`plant ${plant.name} needs the native build and ${process.platform} has none: ${sidesAvailable().missing.join("; ")}`);
  console.log(`plant ${plant.name}: SKIPPED on this job, which has no native build (it runs on the Windows and macOS jobs)`);

  return true;
}

async function proveOnePlant(plant: Plant): Promise<void> {
  if (skippedHere(plant)) return;

  if (isModel(plant)) {
    await proveModelPlant(plant);

    return;
  }

  const log: string[] = [];

  const env = { ...plantEnvironment(plant), PBT_FAILURE_DIR: join(ARTIFACTS, "plant-failures") };
  const planted = await spawnAndRead(plantCommand(plant), env);

  writeFileSync(join(ARTIFACTS, `plant-${plant.name}.txt`), planted.output);

  if (planted.code !== 1) fail(`plant ${plant.name}: the run ended with code ${planted.code}, not 1 (a failure found)\n${planted.output}`);
  const error = firstError(planted.output);

  if (!error.startsWith(`${plant.rule}:`)) fail(`plant ${plant.name}: the failure is not the rule ${plant.rule}: ${error}`);
  const token = tokenOf(planted.output);

  if (token === "") fail(`plant ${plant.name}: the failure printed no replay token`);
  const replayed = await spawnAndRead(plantCommand(plant), { ...env, PBT_REPLAY: token });

  writeFileSync(join(ARTIFACTS, `replay-${plant.name}.txt`), replayed.output);

  if (replayed.code !== 1 || firstError(replayed.output) !== error) fail(`plant ${plant.name}: the token did not fail the same way (code ${replayed.code}): ${firstError(replayed.output)}`);
  await proveKeptFiles(plant, replayed.output, error, log);
  const fixed = await spawnAndRead(plantCommand(plant), { PBT_REPLAY: token, PBT_FAILURE_DIR: env.PBT_FAILURE_DIR });

  writeFileSync(join(ARTIFACTS, `fixed-${plant.name}.txt`), fixed.output);

  if (fixed.code !== 0) fail(`plant ${plant.name}: the token fails without the plant (code ${fixed.code})\n${fixed.output}`);
  log.push(`plant ${plant.name}: ${plant.rule} failed with "${error}"`);
  log.push(`  shrunk to: ${counterexampleOf(planted.output)}`);
  log.push(`  replay: PBT_REPLAY=${token} (failed the same way; passes without the plant)`);
  await showShrunkApp(plant, replayed.output, log);
  // One block per plant: the plants run side by side, so their lines are printed together when each ends.
  console.log(log.join("\n"));
}

/**
 * Which plants a run proves: all of them, or one of the CI steps that each stay under 4 minutes: those of the text rules, those of the reference rule, those of
 * the instances rule, the other property tests', those of the reload and of the service model, which run on every engine of the
 * machine, and the other models'.
 */
type PlantSet = "all" | "props" | "text" | "reference" | "instances" | "models" | "reload" | "services" | "edit";

function plantSetOf(plant: Plant): PlantSet {
  if (plant.test.endsWith("reload.tear.ts")) return "reload";

  if (plant.test.endsWith("services.tear.ts")) return "services";

  if (plant.test.endsWith("edit.tear.ts")) return "edit";

  if (isModel(plant)) return "models";

  if (plant.test.endsWith(TEXT_FILE)) return "text";

  if (plant.test.endsWith(REFERENCE_FILE)) return "reference";

  return plant.test.endsWith(TREE_FILE) ? "instances" : "props";
}

async function plantStep(nightly: boolean, set: PlantSet = "all"): Promise<void> {
  mkdirSync(ARTIFACTS, { recursive: true });

  for (const title of ruleTitles()) {
    if (!PLANTS.some((plant) => plant.rule === title)) fail(`the test "${title}" has no plant in tools/tear/plants/plants.ts`);
  }

  const due = PLANTS.filter((plant) => (set === "all" || plantSetOf(plant) === set) && (nightly || plant.nightly !== true));

  for (const plant of PLANTS.filter((each) => (set === "all" || plantSetOf(each) === set) && !due.includes(each))) console.log(`plant ${plant.name}: proven by the nightly run only`);

  await inPool(due, PARALLEL, async (plant) => {
    await timed(`plant ${plant.name}`, () => proveOnePlant(plant));
  });
}

/**
 * The nightly run is five stages, each in a process of its own: a failure of one (a rule found a counterexample) must not hide the others,
 * so every stage runs and the run fails at the end naming each stage that failed. Each stage prints its replay tokens as it fails.
 */
async function nightlyStages(): Promise<void> {
  const failed: string[] = [];

  for (const stage of ["nightly-rules", "nightly-models", "nightly-printed", "nightly-plants", "nightly-launch"]) {
    const finished = await run([process.execPath, join("tools", "tear", "run.ts"), stage], {});

    if (finished.code !== 0) failed.push(`${stage} (code ${String(finished.code)})`);
  }

  if (failed.length > 0) fail(`the nightly run failed in: ${failed.join(", ")}`);
}

async function main(mode: string | undefined): Promise<void> {
  const planted = Bun.env["SCX_PLANT_BUG"];

  if (mode !== "plant" && planted !== undefined && planted !== "") fail(`SCX_PLANT_BUG=${planted} is set for "${mode}"; only the plant run may plant a bug`);
  const started = performance.now();

  switch (mode) {
    case "tear":
      await tearStep();
      break;
    case "models":
      await modelsStep();
      break;
    case "props":
      await propsStep({});
      break;
    case "props-pictures":
      await propsStep({}, "pictures");
      break;
    case "props-text":
      await propsStep({}, "text");
      break;
    case "props-trees":
      await propsStep({}, "trees");
      break;
    case "props-instances":
      await propsStep({}, "instances");
      break;
    case "nightly":
      await nightlyStages();
      break;
    case "nightly-rules":
      await propsStep({ PBT_PROFILE: "nightly", PBT_SEED: nightlySeed() });
      break;
    case "nightly-models":
      await inPool(runnableModels(), PARALLEL, async (model) => {
        await timed(`nightly model ${model}`, () => expectZero(["bunx", "--bun", "tear", "test", model, "--runs", "2000", "--seed", nightlySeed()]));
      });
      break;
    case "nightly-launch":
      await timed("Scx-launch rules", () => expectZero([process.execPath, "test", LAUNCH_RULES], { PBT_PROFILE: "nightly", PBT_SEED: nightlySeed() }));
      break;
    case "nightly-printed":
      await printedStep(nightlySeed());
      break;
    case "nightly-plants":
      await plantStep(true);
      break;
    case "plant":
      await plantStep(false);
      break;
    case "plant-props":
      await plantStep(false, "props");
      break;
    case "plant-text":
      await plantStep(false, "text");
      break;
    case "plant-ref": {
      const until = reportUntil();

      if (until === undefined) await plantStep(false, "reference");
      else await reportOnly([process.execPath, join("tools", "tear", "run.ts"), "plant-ref"], {}, until);
      break;
    }

    case "plant-instances":
      await plantStep(false, "instances");
      break;
    case "plant-models":
      await plantStep(false, "models");
      break;
    case "plant-reload":
      await plantStep(false, "reload");
      break;
    case "plant-services":
      await plantStep(false, "services");
      break;
    case "plant-edit":
      await plantStep(false, "edit");
      break;
    default:
      fail(`usage: bun tools/tear/run.ts <tear | models | props | props-trees | props-pictures | props-instances | props-text | plant | plant-props | plant-text | plant-ref | plant-instances | plant-models | plant-reload | plant-services | plant-edit | nightly | nightly-rules | nightly-models | nightly-printed | nightly-plants | nightly-launch>, got "${mode}"`);
  }

  mkdirSync(ARTIFACTS, { recursive: true });
  writeFileSync(join(ARTIFACTS, `times-${mode}.json`), `${JSON.stringify({ platform: process.platform, steps: stepTimes }, null, 2)}\n`);
  console.log(`tear ${mode}: ${((performance.now() - started) / 1000).toFixed(1)} s`);
}

await main(Bun.argv[2]);
