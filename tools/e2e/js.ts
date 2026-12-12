import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Shared by the JS bridge E2E tests: where the executables are and how to run scx-js-run. */

/**
 * A JS engine the E2E suite runs against (D-26). The executables of one backend sit in their own build folder: V8 in the
 * default preset, JavaScriptCore in mac-debug-jsc. Windows has V8 only. SCX_BACKENDS=v8 (or jsc) limits a run to one.
 */
export type Backend = { readonly name: "v8" | "jsc"; readonly preset: string };

const V8_BACKEND: Backend = { name: "v8", preset: Bun.env["SCX_PRESET"] ?? (process.platform === "win32" ? "win-debug" : "mac-debug") };
const JSC_BACKEND: Backend = { name: "jsc", preset: Bun.env["SCX_JSC_PRESET"] ?? "mac-debug-jsc" };

function selectedBackends(): readonly Backend[] {
  const available = process.platform === "darwin" ? [V8_BACKEND, JSC_BACKEND] : [V8_BACKEND];
  const wanted = Bun.env["SCX_BACKENDS"]?.split(",").map((name) => name.trim());

  return wanted === undefined ? available : available.filter((backend) => wanted.includes(backend.name));
}

/** Every backend this machine runs, V8 first. */
export const BACKENDS: readonly Backend[] = selectedBackends();

/**
 * How the runtime script is started (D-46): from the snapshot (the default), or by evaluating it ("none", the fallback path
 * every launch takes when no image exists). Both must draw the same tree and pixels. JavaScriptCore has no snapshot: one mode.
 */
export type StartupMode = "snapshot" | "none" | "engine-default";

export function startupModes(backend: Backend): readonly StartupMode[] {
  return backend.name === "v8" ? ["snapshot", "none"] : ["engine-default"];
}

/** Environment that selects `mode` for an example. */
export function startupEnvironment(mode: StartupMode): Readonly<Record<string, string>> {
  return mode === "engine-default" ? {} : { SCX_JS_STARTUP: mode };
}

/** The backend that stands in for tests that do not care which engine runs (the first one selected). */
export const DEFAULT_BACKEND: Backend = BACKENDS[0] ?? V8_BACKEND;

export function binary(name: string, backend: Backend = DEFAULT_BACKEND): string {
  return join("build", backend.preset, "bin", process.platform === "win32" ? `${name}.exe` : name);
}

export type JsLine = {
  readonly type: string;
  readonly op?: string;
  readonly ok?: boolean;
  readonly value?: string;
  readonly status?: string;
  readonly reason?: string;
  readonly detail?: string;
  readonly nodes?: number;
  readonly frameSeq?: number;
  readonly treeHash?: string;
  readonly level?: string;
  readonly text?: string;
  readonly error?: { readonly message: string; readonly stack: string; readonly kind: string };
  readonly liveWhileOpen?: number;
  readonly liveAfter?: number;
  readonly aliveBefore?: boolean;
  readonly aliveAfter?: boolean;
  readonly shutdown?: boolean;
  readonly listenerErrors?: number;
  readonly listenerError?: string;
  readonly backend?: string;
  readonly version?: string;
  readonly restartable?: boolean;
  readonly inspectable?: boolean;
  readonly restarted?: boolean;
  readonly releaseBefore?: number;
  readonly releaseAfter?: number;
  readonly checked?: number;
  readonly wrong?: number;
  readonly requested?: string;
  readonly used?: boolean;
  readonly missing?: boolean;
};

export type JsRun = {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly lines: readonly JsLine[];
};

function parseLines(stdout: string): JsLine[] {
  const lines: JsLine[] = [];

  for (const line of stdout.split(/\r?\n/u)) {
    if (!line.startsWith("{")) continue;
    // SAFETY: scx-js-run prints one JSON object per line, in the shape of JsLine (engine/js-run/js_run.cc).
    lines.push(JSON.parse(line) as JsLine);
  }

  return lines;
}

/** Runs scx-js-run of one backend, keeps its output as an artifact under `artifactDir/<name>.jsonl`, and parses it. */
export async function runJs(artifactDir: string, name: string, args: readonly string[], backend: Backend = DEFAULT_BACKEND, timeoutMs = 30_000): Promise<JsRun> {
  const child = Bun.spawn([binary("scx-js-run", backend), ...args], { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  clearTimeout(timer);
  mkdirSync(artifactDir, { recursive: true });
  writeFileSync(join(artifactDir, `${name}.jsonl`), `# scx-js-run (${backend.name}) ${args.join(" ")}\n# exit ${code}\n${stdout}${stderr === "" ? "" : `# stderr\n${stderr}`}`);

  return { code, stdout, stderr, lines: parseLines(stdout) };
}

export function stepsOf(run: JsRun, op: string): readonly JsLine[] {
  return run.lines.filter((line) => line.type === "step" && line.op === op);
}

/** The one step of that op; throws when the run did not have exactly one. */
export function stepOf(run: JsRun, op: string): JsLine {
  const steps = stepsOf(run, op);
  const [only] = steps;

  if (only === undefined || steps.length !== 1) throw new Error(`expected one ${op} step, got ${steps.length}: ${run.stdout}`);

  return only;
}

export function summaryOf(run: JsRun): JsLine {
  const summary = run.lines.at(-1);

  if (summary?.type !== "summary") throw new Error(`scx-js-run printed no summary: ${run.stdout}${run.stderr}`);

  return summary;
}

export function ensureDirectoryOf(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
}
