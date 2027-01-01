/**
 * Experiment E5 (plans/launcher-l1-design.md, section 8): does an app that the launcher opens come to the front? An app that is not
 * running and one that is, 20 times each. In each round a window of ours has the keyboard, then the launcher's lab takes it, as after
 * its shortcut, and opens the app. All three are programs of our own.
 *
 *   bun run test:e2e:launch:front                    waits up to an hour for 10 minutes without input, and stops when input returns
 *   bun run test:e2e:launch:front --now --rounds 1   at once, for a machine nobody uses (CI)
 *
 * On Windows a process may take the keyboard only after input meant for it, which for the launcher is its shortcut. The script sends a
 * key that no keyboard has (0xE8, "unassigned" in the list of virtual keys) for that, and knows its own key from input of the user. A round where the lab could not become the foreground process says nothing about the app, so
 * it is counted apart. The counts are in artifacts/e2e/launch-services/front.json. Exit 1: an app stayed behind, or rounds are missing.
 */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { until } from "./dev-harness.ts";
import { DEFAULT_BACKEND } from "./js.ts";
import { endsOf, labFolder, Probe, removeProbes, ROOT, startLab, WINDOWS } from "./launch-run.ts";

import type { LabRun } from "./services-run.ts";

const IDLE_MS = 10 * 60_000;
const PATIENCE_MS = 60 * 60_000;
const FRONT_MS = 3000;

const { values } = parseArgs({ options: { now: { type: "boolean", default: false }, rounds: { type: "string", default: "20" } } });
const rounds = Number(values.rounds);

const user32 = WINDOWS
  ? dlopen("user32.dll", {
      FindWindowW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.u64 },
      GetForegroundWindow: { args: [], returns: FFIType.u64 },
      SetForegroundWindow: { args: [FFIType.u64], returns: FFIType.i32 },
      GetWindowThreadProcessId: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u32 },
      GetLastInputInfo: { args: [FFIType.ptr], returns: FFIType.i32 },
      SendInput: { args: [FFIType.u32, FFIType.ptr, FFIType.i32], returns: FFIType.u32 },
    }).symbols
  : undefined;

const kernel32 = WINDOWS ? dlopen("kernel32.dll", { GetTickCount: { args: [], returns: FFIType.u32 } }).symbols : undefined;

const shell = (command: readonly string[]): string => Bun.spawnSync([...command]).stdout.toString();

/** When Windows last saw input, in milliseconds since it started. */
function lastInput(): number {
  const info = new Uint32Array([8, 0]);

  if (user32?.GetLastInputInfo(ptr(info)) !== 1) throw new Error("GetLastInputInfo failed");

  return info[1] ?? 0;
}

/** How long nobody has touched the keyboard or the mouse. */
function idleMs(): number {
  if (kernel32 === undefined) {
    const found = /"HIDIdleTime" = (\d+)/u.exec(shell(["ioreg", "-r", "-k", "HIDIdleTime", "-d", "1"]));

    return found === null ? 0 : Number(found[1]) / 1e6;
  }

  // Both count from the start of Windows and wrap after 49 days.
  return (kernel32.GetTickCount() - lastInput()) >>> 0;
}

/** The time of the last key this script sent. */
let ownInput: number | undefined;

async function sendOwnKey(): Promise<void> {
  const before = lastInput();

  for (const flags of [0, 2]) {
    const input = new DataView(new ArrayBuffer(40));

    // INPUT_KEYBOARD, then KEYBDINPUT: the key at 8, its flags (2: released) at 12.
    input.setUint32(0, 1, true);
    input.setUint16(8, 0xe8, true);
    input.setUint32(12, flags, true);

    if (user32?.SendInput(1, ptr(input.buffer), 40) !== 1) throw new Error("SendInput failed");
  }

  await until("the key of this script", () => (lastInput() === before ? undefined : true));
  ownInput = lastInput();
}

function frontProcess(): number {
  if (user32 === undefined) return Number(/"pid"=(\d+)/u.exec(shell(["sh", "-c", 'lsappinfo info -only pid "$(lsappinfo front)"']))?.[1] ?? 0);
  const id = new Uint32Array(1);

  user32.GetWindowThreadProcessId(user32.GetForegroundWindow(), ptr(id));

  return id[0] ?? 0;
}

async function isFront(ids: () => readonly number[], limitMs: number): Promise<boolean> {
  const end = performance.now() + limitMs;

  while (performance.now() < end) {
    if (ids().includes(frontProcess())) return true;
    await Bun.sleep(20);
  }

  return false;
}

/** On macOS a window that opens activates its app; Windows leaves a new one behind unless it is asked. */
async function bringForward(run: LabRun): Promise<boolean> {
  if (user32 !== undefined) {
    const title = Buffer.from(`${run.title}\0`, "utf16le");
    const window = await until(run.title, () => user32.FindWindowW(null, ptr(title)) || undefined);

    if (user32.GetForegroundWindow() !== window) {
      await sendOwnKey();
      user32.SetForegroundWindow(window);
    }
  }

  return isFront(() => [run.pid], FRONT_MS);
}

/** The probes that were started, by the files they leave. */
const startsOf = (probe: Probe): readonly number[] => readdirSync(probe.folder).flatMap((name) => /^opened-(\d+)\.txt$/u.exec(name)?.slice(1).map(Number) ?? []);

function running(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

async function closeProbes(probe: Probe): Promise<void> {
  for (const pid of startsOf(probe).filter(running)) process.kill(pid);
  await until("the end of the probes", () => (startsOf(probe).some(running) ? undefined : true));
}

/** `invalid`: the round says nothing about the app, and why. */
type Round = { readonly kind: "not running" | "running"; readonly end: "front" | "behind" | "invalid"; readonly why?: string; readonly afterMs?: number };

const RETURNED = "input came back";

const invalid = (kind: Round["kind"], why: string): Round => ({ kind, end: "invalid", why });

/** Input since the last look: the owner is back. */
const touched = (): boolean => !values.now && (ownInput === undefined ? idleMs() < IDLE_MS : lastInput() !== ownInput);

async function openOnce(probe: Probe, kind: Round["kind"]): Promise<Round> {
  if (touched()) return invalid(kind, RETURNED);
  const other = await startLab(DEFAULT_BACKEND, "front-other", []);

  try {
    await until("the other window", () => other.reported("started"));

    if (!(await bringForward(other))) return invalid(kind, "a window of ours did not get the keyboard");
    const folder = labFolder(`${DEFAULT_BACKEND.name}-front-opener`);
    const opener = await startLab(DEFAULT_BACKEND, "front-opener", [{ do: "list" }, { do: "lab", method: "take", args: ["go"] }, { do: "openNamed", name: probe.name }], { folder });

    try {
      await until("the opener", () => (existsSync(join(folder, "waiting")) ? true : undefined));

      if (touched()) return invalid(kind, RETURNED);

      if (!(await bringForward(opener))) return invalid(kind, "a window of ours did not get the keyboard");
      writeFileSync(join(folder, "go"), "");
      const start = performance.now();
      const end = (await endsOf(opener)).at(-1);

      if (end?.code !== undefined) return invalid(kind, `open failed with ${end.code}`);
      const front = await isFront(() => startsOf(probe), FRONT_MS);

      return { kind, end: front ? "front" : "behind", afterMs: Math.round(performance.now() - start) };
    } finally {
      await opener.stop();
    }
  } finally {
    await other.stop();
  }
}

async function waitForQuiet(): Promise<boolean> {
  const end = performance.now() + PATIENCE_MS;

  while (touched()) {
    if (performance.now() > end) return false;
    await Bun.sleep(5000);
  }

  return true;
}

async function runRounds(probe: Probe, kind: Round["kind"], done: Round[]): Promise<void> {
  for (let round = 0; round < rounds && done.at(-1)?.why !== RETURNED; round += 1) {
    if (kind === "not running") await closeProbes(probe);
    const result = await openOnce(probe, kind);

    done.push(result);
    console.log(`${kind} ${round + 1}: ${result.end} ${result.why ?? `after ${result.afterMs ?? 0} ms`}`);
  }
}

/** The counts of one kind, and whether the app was in front every time. */
function countOf(done: readonly Round[], kind: Round["kind"]) {
  const times = (end: Round["end"]): number => done.filter((round) => round.kind === kind && round.end === end).length;

  return { front: times("front"), behind: times("behind"), invalid: times("invalid"), wanted: rounds };
}

async function main(): Promise<number> {
  if (!(await waitForQuiet())) {
    console.log("nobody left the machine alone for 10 minutes within the hour; nothing was opened");

    return 1;
  }

  const done: Round[] = [];
  const before = user32?.GetForegroundWindow() ?? 0n;
  const probe = await Probe.install(DEFAULT_BACKEND);

  try {
    writeFileSync(join(probe.folder, "window"), "");
    await probe.listed();
    await runRounds(probe, "not running", done);
    await runRounds(probe, "running", done);
  } finally {
    await closeProbes(probe);
    probe.remove();
    removeProbes();
    user32?.SetForegroundWindow(before);
  }

  const counts = { notRunning: countOf(done, "not running"), running: countOf(done, "running") };

  writeFileSync(join(ROOT, "front.json"), JSON.stringify({ system: process.platform, ...counts, rounds: done }, null, 2));
  console.log(JSON.stringify(counts));

  return counts.notRunning.front === rounds && counts.running.front === rounds ? 0 : 1;
}

process.exitCode = await main();
