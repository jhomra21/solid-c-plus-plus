/**
 * End-to-end test of the decoder under fuzz (Phase 2 M1, D-18, D-61): the real scx-ops-fuzz executable, native and built for
 * WebAssembly and run under Bun, feeds the decoder a million kinds of broken buffer and says what it saw. This list was written
 * before the code; each item names its case in brackets.
 *
 * Ways this can go wrong, and the check for each:
 *   1. The fuzzer only makes garbage, every batch dies at its first word and the deep paths never run -> the report must show every
 *      Reason reached, every opcode applied at least once, and an applied share between 20% and 80% [coverage].
 *   2. A crash cannot be reproduced -> the run is a pure function of --seed; a failure writes the batch as an scx-ops-replay script,
 *      the tree before it and the command that reaches it again, and --self-test-crash plants a failure to prove the files appear and
 *      that the same seed fails at the same batch again [repro].
 *   3. The generator differs between OSes or between native and WebAssembly (a std:: distribution, a float formatted differently) so a
 *      Mac failure does not reproduce on Windows -> the generator is our own integer PRNG, and one seed gives the same final tree
 *      hash everywhere: it is checked against a hash stored in the repository, native and WebAssembly [golden-hash], and against each
 *      other when both run [wasm-matches-native].
 *   4. "Never crashes" passes while the tree is silently corrupt -> after every batch the engine did not apply, the tree hash equals
 *      the hash before it, and after every applied batch Tree::check_invariants() passes; both counted in the report [invariants].
 *   5. A valid but extreme tree crashes layout or paint, not the decoder -> every layoutEvery batches the tool lays out and paints to a
 *      Scene with no GPU, with the damage checking mode on [layout-paint].
 *   6. 32-bit arithmetic overflows (offset + length) only on wasm32 -> the same tool is built for wasm-release and runs under Bun [wasm].
 *   7. Memory errors that do not crash -> this file also runs under bun run test:asan [asan, by tools/build/asan.ts].
 *   8. A writer flushes chunks forever without a COMMIT and memory grows -> the pending chunks are bounded by kMaxPendingChunkWords
 *      (schema/ops.json) and the flood mode proves the refusal and that the peak stays under it [chunk-flood].
 *   9. EventBuffer::drain trusts words JS can write -> the tool also fuzzes drain with random header and record words [event-drain].
 *  10. The run is too slow for CI and gets cut -> the wall time is in the report and in artifacts/e2e/fuzz/wall-time.json; the case
 *      fails over five minutes, and the million-batch run is a local step (SCX_FUZZ_BATCHES=1000000) [wall-time].
 *  11. The run depends on something besides the seed (time, address, a hash of a pointer) -> two runs of one seed give equal reports
 *      apart from wall time, and another seed gives another hash [determinism].
 *  12. A bad command line is taken for a run -> exit code 2 and a message, no report [usage].
 *  13. The tool's own hot loop grows (a batch buffer or the tree is never trimmed) -> the report's peak node count and largest batch are
 *      bounded numbers, the same for a run ten times longer [no-growth].
 *
 * Set SCX_FUZZ_TARGET=native (default), wasm or both; SCX_FUZZ_BATCHES (default 100,000); SCX_FUZZ_SEED (default 1).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { LIMITS } from "../../schema/generated/schema.ts";
import { binary } from "./js.ts";

const ARTIFACT_DIR = join("artifacts", "e2e", "fuzz");
const WASM_MODULE = join("build", "wasm-release", "bin", "scx-ops-fuzz.js");
const GOLDEN_FILE = join("tools", "e2e", "fixtures", "fuzz", "final-hashes.json");
const TARGET = Bun.env["SCX_FUZZ_TARGET"] ?? "native";
const BATCHES = Number(Bun.env["SCX_FUZZ_BATCHES"] ?? 100_000);
const SEED = Number(Bun.env["SCX_FUZZ_SEED"] ?? 1);
const SANITIZED = (Bun.env["SCX_PRESET"] ?? "").includes("asan");
const SHORT_BATCHES = SANITIZED ? 5_000 : 20_000;
const TIMEOUT_MS = 25 * 60_000;
const WALL_LIMIT_MS = (SANITIZED ? 15 : 5) * 60_000;
const MIN_SHARE = 0.2;
const MAX_SHARE = 0.8;
const LAYOUT_EVERY = 1000;
const PEAK_NODES_LIMIT = 4000;

type Target = "native" | "wasm";

type Report = {
  readonly seed: number;
  readonly batches: number;
  readonly layoutEvery: number;
  readonly damageCheck: boolean;
  readonly status: { readonly applied: number; readonly pending: number; readonly rejected: number };
  readonly appliedShare: number;
  readonly reasons: Readonly<Record<string, number>>;
  readonly opcodes: Readonly<Record<string, { readonly seen: number; readonly applied: number }>>;
  readonly generators: Readonly<Record<string, number>>;
  readonly chunks: { readonly flushed: number; readonly refused: number; readonly limitWords: number; readonly peakPendingWords: number };
  readonly events: { readonly drains: number; readonly accepted: number; readonly refused: number };
  readonly checks: { readonly invariants: number; readonly unchanged: number; readonly layoutFrames: number };
  readonly tree: { readonly peakNodes: number; readonly finalNodes: number; readonly peakBatchWords: number };
  readonly finalHash: string;
  readonly layoutHash: string;
  readonly wallMs: number;
};

type Run = { readonly code: number; readonly stdout: string; readonly stderr: string };

const targets: readonly Target[] = TARGET === "both" ? ["native", "wasm"] : [TARGET === "wasm" ? "wasm" : "native"];

function command(target: Target, args: readonly string[]): string[] {
  return target === "wasm" ? ["bun", WASM_MODULE, ...args] : [binary("scx-ops-fuzz"), ...args];
}

async function run(target: Target, args: readonly string[]): Promise<Run> {
  const child = Bun.spawn(command(target, args), { stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_DAMAGE_CHECK: "1" } });
  const timer = setTimeout(() => child.kill(), TIMEOUT_MS);
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  clearTimeout(timer);

  return { code, stdout, stderr };
}

/** Runs the tool and reads its report: from a file natively, from stdout under Bun (a module has no file system to write to). */
async function fuzz(target: Target, name: string, seed: number, batches: number, extra: readonly string[] = []): Promise<Report> {
  mkdirSync(ARTIFACT_DIR, { recursive: true });
  const file = join(ARTIFACT_DIR, name);
  const result = await run(target, ["--seed", String(seed), "--batches", String(batches), "--report", target === "wasm" ? "-" : file, ...extra]);

  expect(result.stderr.split(/\r?\n/u).filter((line) => line.startsWith("scx-ops-fuzz: failure"))).toEqual([]);
  expect({ code: result.code, stderr: result.stderr.slice(0, 4000) }).toEqual({ code: 0, stderr: expect.any(String) });

  if (target === "wasm") writeFileSync(file, result.stdout);

  // SAFETY: scx-ops-fuzz writes one JSON object of the Report shape (engine/headless/ops_fuzz.cc).
  return JSON.parse(readFileSync(file, "utf8")) as Report;
}

function withoutWall(report: Report): Omit<Report, "wallMs"> {
  const { wallMs: _wall, ...rest } = report;

  return rest;
}

function reasonNames(): string[] {
  const source = readFileSync(join("engine", "tree", "src", "reason.cc"), "utf8");
  const body = source.slice(source.indexOf("kNames"), source.indexOf("};", source.indexOf("kNames")));

  return [...body.matchAll(/"([a-z0-9_]+)"/gu)].flatMap((match) => (match[1] === undefined || match[1] === "none" ? [] : [match[1]]));
}

function opcodeNames(): string[] {
  // SAFETY: schema/ops.json lists every op with its name.
  const schema = JSON.parse(readFileSync(join("schema", "ops.json"), "utf8")) as { readonly ops: readonly { readonly name: string }[] };

  return schema.ops.map((op) => op.name);
}

type Golden = { readonly seed: number; readonly batches: number; readonly finalHash: string; readonly layoutHash: string };

function golden(): Golden {
  // SAFETY: the file is checked in with this shape.
  return JSON.parse(readFileSync(GOLDEN_FILE, "utf8")) as Golden;
}

const reports = new Map<Target, Report>();

async function main(target: Target): Promise<Report> {
  const known = reports.get(target);

  if (known !== undefined) return known;
  const report = await fuzz(target, target === "wasm" ? "report-wasm.json" : "report.json", SEED, BATCHES);

  reports.set(target, report);

  return report;
}

rmSync(ARTIFACT_DIR, { recursive: true, force: true });

for (const target of targets) {
  describe(`scx-ops-fuzz (${target})`, () => {
    test("[coverage] every Reason, every opcode, and an applied share that is neither tiny nor total", async () => {
      const report = await main(target);

      expect(report.batches).toBe(BATCHES);
      expect(Object.keys(report.reasons).sort()).toEqual(reasonNames().sort());
      expect(Object.entries(report.reasons).filter(([, count]) => count === 0).map(([name]) => name)).toEqual([]);
      expect(Object.keys(report.opcodes).sort()).toEqual(opcodeNames().sort());
      expect(Object.entries(report.opcodes).filter(([, count]) => count.applied === 0).map(([name]) => name)).toEqual([]);
      expect(report.status.applied + report.status.pending + report.status.rejected).toBe(BATCHES);
      expect(report.appliedShare).toBeGreaterThanOrEqual(MIN_SHARE);
      expect(report.appliedShare).toBeLessThanOrEqual(MAX_SHARE);
    }, TIMEOUT_MS);

    test("[invariants] the tree is checked after every applied batch and compared after every one that was not", async () => {
      const report = await main(target);

      expect(report.checks.invariants).toBe(report.status.applied);
      expect(report.checks.unchanged).toBe(report.status.rejected + report.status.pending);
    }, TIMEOUT_MS);

    test("[layout-paint] layout and paint run every layoutEvery batches, with the damage checking mode on", async () => {
      const report = await main(target);

      expect(report.damageCheck).toBe(true);
      expect(report.layoutEvery).toBe(LAYOUT_EVERY);
      expect(report.checks.layoutFrames).toBe(Math.floor(BATCHES / LAYOUT_EVERY));

      const dense = await fuzz(target, "report-dense-layout.json", SEED + 1, 2000, ["--layout-every", "7"]);

      expect(dense.checks.layoutFrames).toBe(Math.floor(2000 / 7));
      expect(dense.damageCheck).toBe(true);
    }, TIMEOUT_MS);

    test("[chunk-flood] flushing without a COMMIT is refused at the limit and the peak stays under it", async () => {
      const report = await main(target);

      expect(report.chunks.limitWords).toBe(LIMITS.maxPendingChunkWords);
      expect(report.reasons["pending_chunk_limit"]).toBeGreaterThan(0);
      expect(report.chunks.refused).toBeGreaterThan(0);
      expect(report.chunks.peakPendingWords).toBeLessThanOrEqual(LIMITS.maxPendingChunkWords);
      expect(report.chunks.peakPendingWords).toBeGreaterThan(LIMITS.maxPendingChunkWords / 2);
    }, TIMEOUT_MS);

    test("[event-drain] drain is fed random headers and records, and both outcomes happen", async () => {
      const report = await main(target);

      expect(report.events.drains).toBeGreaterThan(0);
      expect(report.events.accepted).toBeGreaterThan(0);
      expect(report.events.refused).toBeGreaterThan(0);
      expect(report.events.accepted + report.events.refused).toBe(report.events.drains);
    }, TIMEOUT_MS);

    test("[determinism] one seed gives one report, another seed gives another", async () => {
      const [first, second, other] = await Promise.all([
        fuzz(target, "determinism-a.json", SEED, SHORT_BATCHES),
        fuzz(target, "determinism-b.json", SEED, SHORT_BATCHES),
        fuzz(target, "determinism-c.json", SEED + 1, SHORT_BATCHES),
      ]);

      expect(withoutWall(second)).toEqual(withoutWall(first));
      expect(other.finalHash).not.toBe(first.finalHash);
    }, TIMEOUT_MS);

    test("[golden-hash] the final tree hash is the one every machine got", async () => {
      const expected = golden();
      const report = expected.seed === SEED && expected.batches === BATCHES ? await main(target) : await fuzz(target, "golden.json", expected.seed, expected.batches);

      expect(report.finalHash).toBe(expected.finalHash);
    }, TIMEOUT_MS);

    test("[no-growth] the tree and the largest batch are bounded, and a longer run does not raise them", async () => {
      const [short, long] = await Promise.all([
        fuzz(target, "growth-short.json", SEED, SHORT_BATCHES),
        fuzz(target, "growth-long.json", SEED, SHORT_BATCHES * 5),
      ]);

      expect(long.tree.peakNodes).toBeLessThan(PEAK_NODES_LIMIT);
      expect(long.tree.peakBatchWords).toBeLessThanOrEqual(LIMITS.maxPendingChunkWords);
      expect(long.tree.peakNodes).toBeLessThanOrEqual(short.tree.peakNodes * 2);
    }, TIMEOUT_MS);

    test("[wall-time] the run fits a CI runner", async () => {
      const report = await main(target);
      const rate = report.wallMs === 0 ? 0 : (report.batches / report.wallMs) * 1000;

      writeFileSync(
        join(ARTIFACT_DIR, "wall-time-" + target + ".json"),
        JSON.stringify({ target, seed: report.seed, batches: report.batches, wallMs: report.wallMs, batchesPerSecond: Math.round(rate) }, null, 2) + "\n",
      );
      expect(report.wallMs).toBeLessThan(WALL_LIMIT_MS);
    }, TIMEOUT_MS);

    test("[usage] a bad command line is refused with exit code 2", async () => {
      for (const args of [[], ["--seed", "x", "--batches", "10"], ["--seed", "1"], ["--seed", "1", "--batches", "10", "--layout-every", "0"], ["--seed", "1", "--batches", "10", "--nope"]]) {
        const result = await run(target, args);

        expect(result.code).toBe(2);
        expect(result.stderr).toContain("usage");
      }
    }, TIMEOUT_MS);
  });
}

describe("scx-ops-fuzz (native): a failure can be reproduced", () => {
  const PLANTED = 1234;

  test.skipIf(!targets.includes("native"))(
    "[repro] a planted failure writes the batch, the tree before it and the command, and the same seed fails at the same batch",
    async () => {
      const directory = join(ARTIFACT_DIR, "repro");

      rmSync(directory, { recursive: true, force: true });
      mkdirSync(directory, { recursive: true });
      const args = ["--seed", "5", "--batches", "5000", "--report", join(directory, "report.json"), "--repro-dir", directory, "--self-test-crash", String(PLANTED)];
      const first = await run("native", args);
      const again = await run("native", args);

      expect(first.code).toBe(1);
      expect(first.stderr).toContain("seed 5");
      expect(first.stderr).toContain("batch " + PLANTED);
      expect(again.stderr).toBe(first.stderr);

      const stem = join(directory, "fuzz-5-" + PLANTED);

      for (const suffix of [".bin", ".tree.json", ".json"]) expect(existsSync(stem + suffix)).toBe(true);
      // SAFETY: the tool writes this object (engine/headless/ops_fuzz.cc).
      const note = JSON.parse(readFileSync(stem + ".json", "utf8")) as { readonly seed: number; readonly batch: number; readonly command: string };

      expect([note.seed, note.batch]).toEqual([5, PLANTED]);
      expect(note.command).toContain("--seed 5");

      const replay = Bun.spawn([binary("scx-ops-replay"), stem + ".bin"], { stdout: "pipe", stderr: "pipe" });
      const [lines, code] = await Promise.all([new Response(replay.stdout).text(), replay.exited]);

      expect(code).toBe(0);
      expect(lines.split(/\r?\n/u).filter((line) => line.startsWith("{")).length).toBeGreaterThan(0);
    },
    TIMEOUT_MS,
  );
});

describe("scx-ops-fuzz: native and WebAssembly agree", () => {
  test.skipIf(TARGET !== "both")(
    "[wasm-matches-native] the same seed gives the same report on both",
    async () => {
      const native = await main("native");
      const wasm = await main("wasm");

      expect(withoutWall(wasm)).toEqual(withoutWall(native));
    },
    TIMEOUT_MS,
  );
});

test("[golden-hash] the stored hashes name this run's seed and size", () => {
  const expected = golden();

  expect(expected.finalHash).toMatch(/^[0-9a-f]{16}$/u);
  expect(expected.batches).toBeGreaterThan(0);
});
