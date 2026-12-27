import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { applyPlant } from "../plants/plants.ts";
import { PROOFS } from "./proofs.ts";

import type { Proof } from "./proofs.ts";

/**
 * `bun tools/tear/replaced/run.ts [proof id ...]`: for each proof, plants its bug, runs the old test rows and the tear rule on it, runs both
 * again without the plant, replays the tear token, and writes artifacts/tear/t5/replaced/<id>.json. It changes nothing a commit holds: a
 * TypeScript plant is a patch of one source file that is written for the length of the run and put back, also when a run fails.
 *
 * Ways it can fail, each with its own message:
 *  1. The patch matches no text, or several places (applyPlant throws): the proof is not a plant.
 *  2. The source file is not put back: the run restores the exact bytes it read, in a finally.
 *  3. A run that is killed at its time limit counts as a failure of that side with the word "timeout" in its note.
 */

const OUT = join("artifacts", "tear", "t5", "replaced");
const OLD_LIMIT_MS = 900_000;

type Ran = { readonly code: number | null; readonly seconds: number; readonly output: string };

async function spawnAndRead(command: readonly string[], env: Readonly<Record<string, string>>, limitMs: number): Promise<Ran> {
  const started = performance.now();
  const child = Bun.spawn([...command], { env: { ...Bun.env, ...env }, stdout: "pipe", stderr: "pipe", timeout: limitMs, killSignal: "SIGKILL" });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);

  return { code, seconds: (performance.now() - started) / 1000, output: stdout + stderr };
}

type Row = { readonly name: string; readonly passed: boolean; readonly ms: number };

/** The (pass) and (fail) lines of bun test, each case once (a failure is printed again in the summary). */
function rowsOf(output: string): readonly Row[] {
  const rows = new Map<string, Row>();

  for (const match of output.matchAll(/^\((pass|fail)\) (.*?) \[([\d.]+)(ms|s)\]\s*$/gmu)) {
    const [, state, name, amount, unit] = match;

    if (name === undefined || amount === undefined) continue;
    rows.set(name, { name, passed: state === "pass", ms: Number(amount) * (unit === "s" ? 1000 : 1) });
  }

  return [...rows.values()];
}

function tokenOf(output: string): string {
  return /PBT_REPLAY=(tpbt2_\S+)/u.exec(output)?.[1] ?? "";
}

function firstError(output: string): string {
  return (/^\s*Error:\s+(.*)$/mu.exec(output)?.[1] ?? "").replace(/^Explicit example #\d+ failed: /u, "").slice(0, 300);
}

function oldCommand(proof: Proof): readonly string[] {
  return [process.execPath, "test", join("tools", "e2e", proof.old.file), "-t", proof.old.pattern];
}

function tearCommand(proof: Proof): readonly string[] {
  if (proof.tear.test.endsWith(".tear.ts")) return ["bunx", "--bun", "tear", "test", proof.tear.test, "--runs", "50", "--seed", "1", "--json"];

  return [process.execPath, "test", `./${proof.tear.test}`, "-t", `${proof.tear.rule}$`];
}

type Side = { readonly code: number | null; readonly seconds: number; readonly failed: readonly string[]; readonly passedCount: number; readonly error: string; readonly token: string };

function sideOf(ran: Ran): Side {
  const rows = rowsOf(ran.output);

  return {
    code: ran.code,
    seconds: Number(ran.seconds.toFixed(1)),
    failed: rows.filter((row) => !row.passed).map((row) => row.name),
    passedCount: rows.filter((row) => row.passed).length,
    error: ran.code === null ? "timeout" : firstError(ran.output),
    token: tokenOf(ran.output),
  };
}

/** A tear model's token and failing assertion, from its JSON report. */
function modelSide(ran: Ran): Side {
  const start = ran.output.indexOf("{");
  let token = "";
  let error = "";

  if (start >= 0) {
    // SAFETY: `tear test --json` prints its report as one JSON object (tools/tear/run.ts reads it the same way).
    const report = JSON.parse(ran.output.slice(start)) as { failure?: { replayToken: string; kind: { name?: string; message?: string } } };

    token = report.failure?.replayToken ?? "";
    error = `${report.failure?.kind.name ?? ""}: ${(report.failure?.kind.message ?? "").split("\n")[0] ?? ""}`.slice(0, 300);
  }

  return { code: ran.code, seconds: Number(ran.seconds.toFixed(1)), failed: [], passedCount: 0, error, token };
}

function readSide(proof: Proof, ran: Ran): Side {
  return proof.tear.test.endsWith(".tear.ts") ? modelSide(ran) : sideOf(ran);
}

async function replay(proof: Proof, token: string, env: Readonly<Record<string, string>>): Promise<string> {
  if (token === "") return "no token";
  const model = proof.tear.test.endsWith(".tear.ts");
  const command = model ? ["bunx", "--bun", "tear", "test", proof.tear.test, "--json", "--replay", token] : [...tearCommand(proof)];
  const again = await spawnAndRead(command, model ? env : { ...env, PBT_REPLAY: token }, OLD_LIMIT_MS);
  const side = readSide(proof, again);

  return `exit ${String(side.code)}: ${side.error}`;
}

/** The plant, applied for the length of `body`. */
async function planted<T>(proof: Proof, body: (env: Readonly<Record<string, string>>) => Promise<T>): Promise<T> {
  const patch = proof.plant.patch;

  if (patch === undefined) return body({ SCX_PLANT_BUG: proof.plant.name, SCX_PLANT_PROOF: "1" });
  const original = readFileSync(patch.file, "utf8");

  writeFileSync(patch.file, applyPlant(patch, patch.file, original));

  try {
    return await body({ SCX_PLANT_PROOF: "1" });
  } finally {
    writeFileSync(patch.file, original);
  }
}

async function runProof(proof: Proof): Promise<void> {
  const clean = { old: sideOf(await spawnAndRead(oldCommand(proof), {}, OLD_LIMIT_MS)), tear: readSide(proof, await spawnAndRead(tearCommand(proof), {}, OLD_LIMIT_MS)) };

  const result = await planted(proof, async (env) => {
    const old = sideOf(await spawnAndRead(oldCommand(proof), env, OLD_LIMIT_MS));
    const ranTear = await spawnAndRead(tearCommand(proof), env, OLD_LIMIT_MS);
    const tear = readSide(proof, ranTear);

    return { old, tear, replayed: await replay(proof, tear.token, env) };
  });

  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${proof.id}.json`), `${JSON.stringify({ id: proof.id, plant: proof.plant.name, clean, ...result }, null, 2)}\n`);
  console.log(`${proof.id}: plant ${proof.plant.name}; old test: ${result.old.failed.length} failed of ${result.old.failed.length + result.old.passedCount} (${result.old.seconds} s); tear: exit ${String(result.tear.code)} (${result.tear.seconds} s) ${result.tear.error} ${result.tear.token}; replay ${result.replayed}; clean: old exit ${String(clean.old.code)}, tear exit ${String(clean.tear.code)}`);
}

async function main(): Promise<void> {
  const wanted = Bun.argv.slice(2);
  const chosen = wanted.length === 0 ? PROOFS : PROOFS.filter((proof) => wanted.includes(proof.id));

  if (chosen.length === 0) throw new Error(`no proof is named ${wanted.join(", ")}; they are ${PROOFS.map((proof) => proof.id).join(", ")}`);

  for (const proof of chosen) await runProof(proof);
}

await main();
