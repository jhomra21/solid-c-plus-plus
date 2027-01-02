/**
 * Experiment E5 (plans/launcher-l1-design.md, section 8): does an app that the launcher opens come to the front? An app that is not
 * running and one that is, 20 times each. In each round a window of ours has the keyboard, then the launcher's lab takes it, as after
 * its shortcut, and opens the app. All three are programs of our own.
 *
 *   bun run test:e2e:launch:front                    waits up to an hour for 10 minutes without input, and stops when input returns
 *   bun run test:e2e:launch:front --now --rounds 1   at once, for a machine nobody uses (CI)
 *
 * On Windows a process may take the keyboard only after input meant for it, which for the launcher is its shortcut. Here it is a click:
 * the script looks that the point belongs to a window of ours, clicks it and puts the pointer back. It knows its own click from input of
 * the user. Windows gives the script no input while the window in front belongs to an administrator's program, so a new window of ours
 * takes the front first.
 * Windows does not always insist on its rule, and then any app could come to the front. So after each round this process, which has no
 * right to, tries to bring the other window forward: `strict` is true when Windows refused. A round where the lab could not become the foreground process says nothing about the app, so
 * it is counted apart. The counts are in artifacts/e2e/launch-services/front.json. Exit 1: an app stayed behind, or rounds are missing.
 */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { copyFileSync, existsSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { until } from "./dev-harness.ts";
import { binary, DEFAULT_BACKEND } from "./js.ts";
import { endsOf, labFolder, Probe, removeProbes, ROOT, startLab, WINDOWS } from "./launch-run.ts";

import type { LabRun } from "./services-run.ts";

const IDLE_MS = 10 * 60_000;
const PATIENCE_MS = 60 * 60_000;
const FRONT_MS = 3000;
const TOPMOST = -1n;
const NOT_TOPMOST = -2n;

/** SWP_NOSIZE, SWP_NOMOVE and SWP_NOACTIVATE. */
const KEEP_PLACE = 0x13;

const { values } = parseArgs({ options: { now: { type: "boolean", default: false }, rounds: { type: "string", default: "20" } } });
const rounds = Number(values.rounds);

const user32 = WINDOWS
  ? dlopen("user32.dll", {
      FindWindowW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.u64 },
      GetForegroundWindow: { args: [], returns: FFIType.u64 },
      SetForegroundWindow: { args: [FFIType.u64], returns: FFIType.i32 },
      GetWindowThreadProcessId: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u32 },
      GetLastInputInfo: { args: [FFIType.ptr], returns: FFIType.i32 },
      GetCursorPos: { args: [FFIType.ptr], returns: FFIType.i32 },
      SetCursorPos: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
      GetWindowRect: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
      SetWindowPos: { args: [FFIType.u64, FFIType.i64, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.u32], returns: FFIType.i32 },
      WindowFromPoint: { args: [FFIType.u64], returns: FFIType.u64 },
      SetThreadDpiAwarenessContext: { args: [FFIType.i64], returns: FFIType.i64 },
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

/** The last input that is not new: the one before the first round, or a click of this script. */
let knownInput: number | undefined;

type Point = { readonly x: number; readonly y: number };

function pointer(): Point {
  const pair = new Int32Array(2);

  user32?.GetCursorPos(ptr(pair));

  return { x: pair[0] ?? 0, y: pair[1] ?? 0 };
}

function middleOf(window: bigint): Point {
  const rect = new Int32Array(4);

  user32?.GetWindowRect(window, ptr(rect));
  const [left = 0, top = 0, right = 0, bottom = 0] = rect;

  return { x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2) };
}

/**
 * Moves the pointer there, and says whether it is there and over that window. It does not move while an administrator's program is in
 * front, and a click would then go to what is under it.
 */
function pointAt(window: bigint, { x, y }: Point): boolean {
  user32?.SetCursorPos(x, y);
  const now = pointer();

  return now.x === x && now.y === y && user32?.WindowFromPoint((BigInt(y) << 32n) | BigInt(x)) === window;
}

function sendClick(): void {
  for (const flags of [2, 4]) {
    const input = new DataView(new ArrayBuffer(40));

    // INPUT_MOUSE, then MOUSEINPUT: its flags (2: left button down, 4: up) are at 20.
    input.setUint32(20, flags, true);

    if (user32?.SendInput(1, ptr(input.buffer), 40) !== 1) throw new Error("SendInput failed");
  }
}

/** One click on a window of ours, and the pointer goes back. False: the pointer did not get there, and nothing was clicked. */
async function click(window: bigint): Promise<boolean> {
  const old = pointer();
  const middle = middleOf(window);
  let ours = false;

  user32?.SetWindowPos(window, TOPMOST, 0, 0, 0, 0, KEEP_PLACE);

  // The window is invisible until its first frame is drawn.
  for (let look = 0; look < 100 && !ours; look += 1) {
    ours = pointAt(window, middle);

    if (!ours) await Bun.sleep(20);
  }

  if (ours) sendClick();
  await Bun.sleep(100);
  user32?.SetCursorPos(old.x, old.y);
  user32?.SetWindowPos(window, NOT_TOPMOST, 0, 0, 0, 0, KEEP_PLACE);
  await Bun.sleep(50);
  knownInput = lastInput();

  return ours;
}

/** What an expression of AppKit gives, asked by a new process, which sees the state of now. */
const appKit = (expression: string): string => shell(["osascript", "-l", "JavaScript", "-e", `ObjC.import("AppKit"); ${expression}`]).trim();

function frontProcess(): number {
  if (user32 === undefined) return Number(appKit("$.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier"));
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

/** The process id in the name of the file that a probe leaves. */
const startIn = (name: string): readonly number[] => /^opened-(\d+)\.txt$/u.exec(name)?.slice(1).map(Number) ?? [];

async function windowOf(run: LabRun): Promise<bigint> {
  const title = Buffer.from(`${run.title}\0`, "utf16le");

  return until(run.title, () => user32?.FindWindowW(null, ptr(title)) || undefined);
}

/** macOS gives the front to an app that is opened, and to one that the app in front names. So an app of ours is opened, and names it. */
let giver: Probe | undefined;

async function bringForward(run: LabRun): Promise<boolean> {
  if (giver === undefined) return (await click(await windowOf(run))) && isFront(() => [run.pid], FRONT_MS);
  const { entry, folder } = giver;

  shell(["open", entry]);

  if (!(await isFront(() => readdirSync(folder).flatMap(startIn), FRONT_MS))) return false;
  const request = join(folder, "give");

  writeFileSync(`${request}.new`, `${run.pid}\n`);
  renameSync(`${request}.new`, request);

  return isFront(() => [run.pid], FRONT_MS);
}

/** What the system says of a process, for a round that does not count. */
function describe(pid: number): string {
  const command = WINDOWS ? ["tasklist", "/NH", "/FO", "CSV", "/FI", `PID eq ${pid}`] : ["ps", "-o", "comm=", "-p", String(pid)];

  return `${pid} ${shell(command).trim()}`;
}

const notInFront = (run: LabRun): string => `${run.title} (${run.pid}) did not get the keyboard; in front is ${describe(frontProcess())}`;

/** Whether Windows keeps a process that has no right to the front away from it. Undefined on macOS. */
async function isStrict(other: LabRun): Promise<boolean | undefined> {
  if (user32 === undefined) return undefined;
  user32.SetForegroundWindow(await windowOf(other));

  return !(await isFront(() => [other.pid], 300));
}

/** The probes that were started, by the files they leave. */
const startsOf = (probe: Probe): readonly number[] => readdirSync(probe.folder).flatMap(startIn);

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
type Round = { readonly kind: "not running" | "running"; readonly end: "front" | "behind" | "invalid"; readonly why?: string | undefined; readonly afterMs?: number; readonly strict?: boolean | undefined };

const RETURNED = "input came back";

const invalid = (kind: Round["kind"], why: string): Round => ({ kind, end: "invalid", why });

/** Input since the last look: the owner is back. */
function touched(): boolean {
  if (values.now) return false;

  if (!WINDOWS) return idleMs() < IDLE_MS;

  return knownInput === undefined ? idleMs() < IDLE_MS : lastInput() !== knownInput;
}

async function openOnce(probe: Probe, kind: Round["kind"]): Promise<Round> {
  if (touched()) return invalid(kind, RETURNED);
  const other = await startLab(DEFAULT_BACKEND, "front-other", []);

  try {
    await until("the other window", () => other.reported("started"));

    if (!(await bringForward(other))) return invalid(kind, notInFront(other));
    const folder = labFolder(`${DEFAULT_BACKEND.name}-front-opener`);
    const opener = await startLab(DEFAULT_BACKEND, "front-opener", [{ do: "list" }, { do: "lab", method: "take", args: ["go"] }, { do: "openNamed", name: probe.name }], { folder });

    try {
      await until("the opener", () => (existsSync(join(folder, "waiting")) ? true : undefined));

      if (touched()) return invalid(kind, RETURNED);

      if (!(await bringForward(opener))) return invalid(kind, notInFront(opener));
      const startsBefore = startsOf(probe).length;

      writeFileSync(join(folder, "go"), "");
      const start = performance.now();
      const end = (await endsOf(opener)).at(-1);

      if (end?.code !== undefined) return invalid(kind, `open failed with ${end.code}`);
      const front = await isFront(() => startsOf(probe), FRONT_MS);
      const why = front ? undefined : `${startsOf(probe).length - startsBefore} start(s), in front is process ${frontProcess()}, the opener is ${opener.pid}`;
      const afterMs = Math.round(performance.now() - start);

      return { kind, end: front ? "front" : "behind", afterMs, why, strict: await isStrict(other) };
    } finally {
      await opener.stop();
    }
  } finally {
    await other.stop();
  }
}

/** A new window gets the front, also from an administrator's program. Only Windows needs it. */
function takeFront(): Bun.Subprocess | undefined {
  if (!WINDOWS) return undefined;
  const folder = labFolder("front-first");
  const program = join(folder, "scx-probe-first.exe");

  copyFileSync(binary("scx-launch-probe"), program);
  writeFileSync(join(folder, "window"), "");

  return Bun.spawn([program]);
}

async function installGiver(): Promise<Probe> {
  const probe = await Probe.install(DEFAULT_BACKEND);

  writeFileSync(join(probe.folder, "window"), "");

  return probe;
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
    console.log(`${kind} ${round + 1}: ${result.end} after ${result.afterMs ?? 0} ms, strict ${String(result.strict)}${result.why === undefined ? "" : `: ${result.why}`}`);
  }
}

/** The counts of one kind, and whether the app was in front every time. */
function countOf(done: readonly Round[], kind: Round["kind"]) {
  const times = (end: Round["end"]): number => done.filter((round) => round.kind === kind && round.end === end).length;

  return { front: times("front"), behind: times("behind"), invalid: times("invalid"), strict: done.filter((round) => round.kind === kind && round.strict === true).length, wanted: rounds };
}

/** Both kinds, with everything that is needed for them, which is gone afterwards. */
async function experiment(): Promise<readonly Round[]> {
  const done: Round[] = [];
  const before = user32?.GetForegroundWindow() ?? 0n;
  const probe = await Probe.install(DEFAULT_BACKEND);
  const first = takeFront();

  try {
    if (!WINDOWS) giver = await installGiver();
    writeFileSync(join(probe.folder, "window"), "");
    await probe.listed();
    await runRounds(probe, "not running", done);
    await runRounds(probe, "running", done);
  } finally {
    first?.kill();

    for (const each of giver === undefined ? [probe] : [probe, giver]) await closeProbes(each);
    removeProbes();
    user32?.SetForegroundWindow(before);
  }

  return done;
}

async function main(): Promise<number> {
  if (!(await waitForQuiet())) {
    console.log("nobody left the machine alone for 10 minutes within the hour; nothing was opened");

    return 1;
  }

  // Real pixels, per monitor.
  user32?.SetThreadDpiAwarenessContext(-4n);

  if (WINDOWS) knownInput = lastInput();
  const done = await experiment();
  const counts = { notRunning: countOf(done, "not running"), running: countOf(done, "running") };

  writeFileSync(join(ROOT, "front.json"), JSON.stringify({ system: process.platform, ...counts, rounds: done }, null, 2));
  console.log(JSON.stringify(counts));

  return counts.notRunning.front === rounds && counts.running.front === rounds ? 0 : 1;
}

process.exitCode = await main();
