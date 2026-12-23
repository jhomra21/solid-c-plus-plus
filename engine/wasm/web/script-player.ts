import type { Capture } from "./wasm-host.ts";
import type { WasmEngine } from "./wasm-host.ts";
import type { VirtualClock } from "./virtual-clock.ts";

/**
 * The page's side of the one script interpreter (engine/scx/include/scx/script_machine.h). The C++ machine decides each step;
 * this loop does what the browser must do for it: dispatch the pointer records to the app's JS and let its microtasks run,
 * move the virtual clock and run the timers, read a frame back from the GPU. The same examples/hello tap.json that the
 * native runner reads is the input.
 *
 * Ways this can go wrong, written before the code:
 *  1. A step finishes before the app handled it (a tap whose handler is still in a microtask): `settle` runs the app's microtasks
 *     and the engine applies before the machine resumes.
 *  2. A handler throws, or the engine refuses a batch, and the script goes on as if it worked: both are read after each step and
 *     handed to the machine as the step's error.
 *  3. A wait step on a page with no virtual clock would run on wall time: it fails with a message that names ?clock=virtual.
 *  4. A snap step with no GPU: it fails with the capture's message rather than returning an empty picture.
 */

const PENDING_INPUT = 2;
const PENDING_WAIT = 3;
const PENDING_SNAP = 5;

export type ScriptPicture = { readonly width: number; readonly height: number; readonly rgba: string };

export type ScriptReport = {
  readonly ok: boolean;
  readonly error: string;
  /** One JSON line per finished step, as the native runner prints them. */
  readonly log: readonly string[];
  readonly trees: Readonly<Record<string, string>>;
  readonly snaps: Readonly<Record<string, ScriptPicture>>;
};

export type ScriptHooks = {
  readonly engine: WasmEngine;
  readonly clock: VirtualClock | undefined;
  /** The page's time, in milliseconds. */
  readonly now: () => number;
  /** Lets the app's microtasks run. */
  readonly settle: () => Promise<void>;
  /** Draws a frame and reads it back; absent with no GPU. */
  readonly capture: (() => Promise<Capture>) | undefined;
};

function toBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let text = "";

  for (let offset = 0; offset < bytes.length; offset += chunk) text += String.fromCharCode(...bytes.subarray(offset, offset + chunk));

  return btoa(text);
}

async function pump(hooks: ScriptHooks): Promise<void> {
  await hooks.settle();
  hooks.engine.apply();
}

/** What the page had reported before a step: how many timer throws, and whether a batch was refused. */
type Seen = { readonly timerErrors: number; readonly refused: boolean };

function seen(hooks: ScriptHooks): Seen {
  return { timerErrors: hooks.clock?.errors.length ?? 0, refused: hooks.engine.refusal() !== undefined };
}

/** What the app reported while a step ran: the first new throw in a handler, then in a timer, then a batch the engine newly refused. */
function problems(hooks: ScriptHooks, before: Seen): string | undefined {
  const dispatch = hooks.engine.dispatchErrorSinceMark();

  if (dispatch !== undefined) return dispatch;

  const timer = hooks.clock?.errors[before.timerErrors];

  if (timer !== undefined) return timer;

  return before.refused ? undefined : hooks.engine.refusal()?.detail;
}

async function takePicture(hooks: ScriptHooks, snaps: Record<string, ScriptPicture>): Promise<string | undefined> {
  if (hooks.capture === undefined) return "this page has no GPU, so it cannot take a picture";
  const image = await hooks.capture();

  snaps[hooks.engine.scriptPath()] = { width: image.width, height: image.height, rgba: toBase64(image.rgba) };

  return undefined;
}

async function moveClock(hooks: ScriptHooks, code: number, before: Seen): Promise<string | undefined> {
  const { engine, clock } = hooks;

  if (clock === undefined) return "a wait step needs the virtual clock: load the page with ?clock=virtual";

  if (code === PENDING_WAIT) await clock.advanceTo(clock.now() + engine.scriptMs(), () => pump(hooks));
  else await clock.runIdle(() => pump(hooks));

  return problems(hooks, before);
}

async function perform(hooks: ScriptHooks, code: number, snaps: Record<string, ScriptPicture>): Promise<string | undefined> {
  hooks.engine.markDispatchErrors();
  const before = seen(hooks);

  if (code === PENDING_SNAP) return takePicture(hooks, snaps);

  if (code === PENDING_INPUT) {
    hooks.engine.dispatchEvents();
    await pump(hooks);

    return problems(hooks, before);
  }

  return moveClock(hooks, code, before);
}

/** Runs the script (the JSON text of a --script file) to its end or its first failure. */
export async function playScript(hooks: ScriptHooks, text: string): Promise<ScriptReport> {
  const { engine } = hooks;
  const snaps: Record<string, ScriptPicture> = {};

  engine.scriptLoad(text);
  let code = engine.scriptNext(Math.floor(hooks.now()));

  while (code >= PENDING_INPUT) {
    let error: string | undefined;

    try {
      error = await perform(hooks, code, snaps);
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    }

    code = engine.scriptResume(error, Math.floor(hooks.now()));
  }

  const trees: Record<string, string> = {};

  for (const entry of engine.scriptTrees()) trees[entry.path] = entry.text;

  return { ok: code === 0, error: code === 0 ? "" : engine.scriptError(), log: engine.scriptLog().split("\n").filter((line) => line !== ""), trees, snaps };
}
