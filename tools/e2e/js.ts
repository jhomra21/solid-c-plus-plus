import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Shared by the JS bridge E2E tests: where the executables are and how to run scx-js-run. */

export function binary(name: string): string {
  const preset = Bun.env["SCX_PRESET"] ?? (process.platform === "win32" ? "win-debug" : "mac-debug");

  return join("build", preset, "bin", process.platform === "win32" ? `${name}.exe` : name);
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
    // SAFETY: scx-js-run prints one JSON object per line, in the shape of JsLine (engine/js-v8/js_run.cc).
    lines.push(JSON.parse(line) as JsLine);
  }

  return lines;
}

/** Runs scx-js-run, keeps its output as an artifact under `artifactDir/<name>.jsonl`, and parses it. */
export async function runJs(artifactDir: string, name: string, args: readonly string[], timeoutMs = 30_000): Promise<JsRun> {
  const child = Bun.spawn([binary("scx-js-run"), ...args], { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  clearTimeout(timer);
  mkdirSync(artifactDir, { recursive: true });
  writeFileSync(join(artifactDir, `${name}.jsonl`), `# scx-js-run ${args.join(" ")}\n# exit ${code}\n${stdout}${stderr === "" ? "" : `# stderr\n${stderr}`}`);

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
