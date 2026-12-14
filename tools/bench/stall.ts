import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * bun run stall [preset] [--ms N]: the Phase 0 stall test in one command (D-57, M5). It runs scx-stress-daw windowed with the
 * meters on signals and then on live slots, stalls the JS thread for 1,000 ms at frame 2,300 (scxApp.stall(), a busy loop), and
 * prints how long the meters and the playhead froze. The Mac verifier runs it on the Mac: `bun run stall mac-release`.
 * The preset must be built first (bun run build <preset>). Each run takes about 20 seconds (2,300 frames at the display's rate).
 */

type Stall = {
  readonly requestedMs: number;
  readonly frameIndex: number;
  readonly freezeMs: number;
  readonly stalledFrameMs: number;
  readonly jsInStalledFrameMs: number;
  readonly longestOtherGapMs: number;
  readonly resumed: boolean;
  readonly clock: string;
};

type Perf = { readonly stall: Stall | null; readonly adapter: string; readonly gpuBackend: string; readonly variant: string };

const VARIANTS = ["signals", "live"] as const;
const DIRECTORY = join("artifacts", "bench", "stall");

function defaultPreset(): string {
  return process.platform === "win32" ? "win-release" : "mac-release";
}

async function runVariant(preset: string, variant: string, stallMs: number): Promise<Perf> {
  const exe = join("build", preset, "bin", process.platform === "win32" ? "scx-stress-daw.exe" : "scx-stress-daw");
  const out = join(DIRECTORY, `${preset}-${variant}-perf.json`);
  const child = Bun.spawn([exe, "--meters", variant, "--bench", "--stall-test", "--stall-ms", String(stallMs), "--perf-out", out], { stdout: "pipe", stderr: "pipe" });
  const [, error, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  if (code !== 0) throw new Error(`${exe} exited ${code}: ${error.trim().split("\n").at(-1) ?? ""}`);

  // SAFETY: scx-stress-daw writes this shape (examples/stress-daw/README.md, perf.json).
  return JSON.parse(readFileSync(out, "utf8")) as Perf;
}

function print(variant: string, perf: Perf): boolean {
  const stall = perf.stall;

  if (stall === null) {
    console.log(`${variant}: perf.json has no stall (the run was too short or the bundle did not stall)`);

    return false;
  }

  console.log(
    `${variant}: the meters and the playhead froze for ${stall.freezeMs.toFixed(1)} ms (asked for ${stall.requestedMs}); the stalled frame took ${stall.stalledFrameMs.toFixed(1)} ms, ` +
      `${stall.jsInStalledFrameMs.toFixed(1)} ms of it in JS; the longest other gap was ${stall.longestOtherGapMs.toFixed(1)} ms; they moved again after: ${stall.resumed}; clock ${stall.clock}`,
  );

  return stall.freezeMs >= stall.requestedMs && stall.resumed;
}

async function main(argv: readonly string[]): Promise<number> {
  const msIndex = argv.indexOf("--ms");
  const stallMs = msIndex >= 0 ? Number(argv[msIndex + 1]) : 1000;
  const preset = argv.find((arg, index) => !arg.startsWith("--") && index !== msIndex + 1) ?? defaultPreset();

  mkdirSync(DIRECTORY, { recursive: true });
  let allFroze = true;

  for (const variant of VARIANTS) {
    const perf = await runVariant(preset, variant, stallMs);

    console.log(`${preset} on ${perf.adapter} (${perf.gpuBackend})`);
    allFroze = print(variant, perf) && allFroze;
  }

  console.log(`artifacts: ${DIRECTORY}`);

  return allFroze ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
