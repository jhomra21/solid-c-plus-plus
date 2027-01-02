import { render, service, ServiceError } from "@scx/solid";
import type { JsonValue, ServiceCall } from "@scx/solid";

import { apps, storage } from "../../../../apps/scx-launch/app/services.ts";
import { report } from "./shared.ts";

/**
 * Runs the steps that launch-apps.test.ts and launch-storage.test.ts put in front of this script, one after the other, and reports how all ended as
 * `ends`. The services are the launcher's real ones.
 */

/** What a call may be given, right or wrong. */
type Careless = (...args: readonly JsonValue[]) => ServiceCall<JsonValue>;

const careless = {
  apps: service<{ list: Careless; open: Careless }>("apps", ["list", "open"]),
  storage: service<{ read: Careless; write: Careless }>("storage", ["read", "write"]),
  lab: service<{ failure: Careless; home: Careless; plan: Careless; take: Careless }>("lab", ["failure", "home", "plan", "take"]),
};

export type Step =
  | { readonly do: "list" }
  | { readonly do: "open"; readonly id: string }
  /** Opens the app of this name in the list that came before. */
  | { readonly do: "openNamed"; readonly name: string }
  /** Starts a list, cancels it after `ms`, and opens at once. */
  | { readonly do: "openDuringList"; readonly id: string; readonly ms: number }
  | { readonly do: "cancelList"; readonly ms: number }
  | { readonly do: "cancelOpen"; readonly id: string }
  | { readonly do: "startOpen"; readonly id: string }
  | { readonly do: "apps"; readonly method: string; readonly args: readonly JsonValue[] }
  | { readonly do: "storage"; readonly method: string; readonly args: readonly JsonValue[] }
  | { readonly do: "lab"; readonly method: "failure" | "home" | "plan" | "take"; readonly args: readonly JsonValue[] }
  /** Writes a JSON text of exactly that many bytes. */
  | { readonly do: "writeBytes"; readonly bytes: number }
  /** Writes `count` texts, each of its number and one letter, and reports after each. */
  | { readonly do: "writeMany"; readonly count: number; readonly bytes: number; readonly letter: string }
  | { readonly do: "wait"; readonly ms: number };

// SAFETY: the test writes this line in front of the script.
const steps = (globalThis as { readonly scxSteps?: readonly Step[] }).scxSteps ?? [];

const pause = (ms: number): Promise<void> => new Promise((resolve) => void setTimeout(resolve, ms));

/** A long text is reported by its length: a console line should stay readable. */
function short(value: JsonValue): JsonValue {
  return String(value) === value && value.length > 1000 ? { length: value.length } : value;
}

async function ending(call: Promise<JsonValue>): Promise<JsonValue> {
  const start = performance.now();

  try {
    return { value: short(await call), ms: performance.now() - start };
  } catch (error) {
    return error instanceof ServiceError ? { code: error.code, message: error.message, ms: performance.now() - start } : { code: `not a ServiceError: ${String(error)}` };
  }
}

const text = (letter: string, bytes: number): string => `"${letter.repeat(bytes - 2)}"`;

let known: readonly { readonly id: string; readonly name: string }[] = [];

async function list(): Promise<JsonValue> {
  known = await apps.list();

  return known;
}

async function openDuringList(id: string, ms: number): Promise<JsonValue> {
  const running = apps.list();
  const listed = ending(running);

  await pause(ms);
  running.cancel();
  const askedAt = Date.now();
  const opened = await ending(apps.open(id));

  return { listed: await listed, opened, askedAt };
}

/** So many writes wait at a time that the service thread is always in the middle of one, and a kill hits it there. */
const WAITING = 8;

async function writeMany(count: number, bytes: number, letter: string): Promise<JsonValue> {
  const waiting: Promise<void>[] = [];

  for (let at = 0; at < count; at += 1) {
    const numbered = `"${String(at).padStart(6, "0")}${letter.repeat(bytes - 8)}"`;

    waiting.push(storage.write("settings", numbered).then(() => report("written", at)));

    if (waiting.length === WAITING) await waiting.shift();
  }

  await Promise.all(waiting);

  return count;
}

async function cancelled(call: ServiceCall<JsonValue>, ms: number): Promise<JsonValue> {
  const end = ending(call);

  await pause(ms);
  call.cancel();

  return end;
}

type Runners = { readonly [K in Step["do"]]: (step: Extract<Step, { readonly do: K }>) => Promise<JsonValue> };

const RUN = {
  list: () => ending(list()),
  open: (step) => ending(apps.open(step.id)),
  openNamed: (step) => ending(apps.open(known.find((app) => app.name === step.name)?.id ?? `no app is named ${step.name}`)),
  openDuringList: (step) => openDuringList(step.id, step.ms),
  cancelList: (step) => cancelled(apps.list(), step.ms),
  cancelOpen: (step) => cancelled(apps.open(step.id), 0),
  startOpen: async (step) => {
    void apps.open(step.id).catch(() => undefined);

    return true;
  },
  apps: (step) => ending((step.method === "list" ? careless.apps.list : careless.apps.open)(...step.args)),
  storage: (step) => ending((step.method === "read" ? careless.storage.read : careless.storage.write)(...step.args)),
  lab: (step) => ending(careless.lab[step.method](...step.args)),
  writeBytes: (step) => ending(storage.write("settings", text("x", step.bytes))),
  writeMany: (step) => writeMany(step.count, step.bytes, step.letter),
  wait: (step) => pause(step.ms).then(() => true),
} satisfies Runners;

async function runAll(): Promise<void> {
  const ends: JsonValue[] = [];

  report("started", true);

  for (const step of steps) {
    // SAFETY: the function is looked up by the step's own kind.
    const run = RUN[step.do] as (step: Step) => Promise<JsonValue>;

    ends.push(await run(step));
  }

  report("ends", ends);
}

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }} />);

void runAll();
