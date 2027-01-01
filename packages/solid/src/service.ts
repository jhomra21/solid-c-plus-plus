import type { Host } from "./host.ts";
import { installedHost } from "./host.ts";

/**
 * Typed C++ services from JS (D-74; plans/launcher-l1-design.md, section 4). A call gives a promise at once and never blocks the
 * frame; the engine brings the answer in a later turn of its loop. Arguments and answers cross as JSON text.
 */

/** The promise of a call, which can also be told that nobody waits for it any more. */
export type ServiceCall<T> = Promise<T> & {
  /**
   * Fails the promise with the code `cancelled`. A call that has not started never runs; one that runs is told. Nothing once it is
   * answered. In a memo: `onCleanup(() => call.cancel())`.
   */
  cancel(): void;
};

/** What an answer can be: a service gives JSON and nothing else. */
export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [member: string]: JsonValue };

/** Why a call failed. `code` is a stable name: an engine code (packages/solid/README.md) or one of the service's own. */
export class ServiceError extends Error {
  override readonly name = "ServiceError";
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Why the host refused a call at once, by the number it returns: services::Refusal in engine/services, in the same order. */
const REFUSALS = [
  ["unsupported", "this host has no services"],
  ["unavailable", "no service can run here: a headless run needs --services, or the service thread cannot start"],
  ["unknown_service", "the app has no service of this name"],
  ["unknown_method", "the service has no method of this name"],
  ["busy", "an earlier call took too long and still holds the service thread"],
  ["too_many_calls", "1,024 calls wait for an answer already"],
  ["arguments_too_large", "the arguments are larger than 1 MiB"],
  ["closing", "the app is closing"],
  ["broken", "the engine refused a batch of this app and takes nothing more from it"],
] as const;

/** The refusal of a host without services (a browser). */
export const UNSUPPORTED = 1;

const ARGUMENTS_TOO_LARGE = 7;

/** A UTF-16 unit is at least one byte of UTF-8, so a longer text is over the engine's limit without being copied there. */
const MAX_ARGUMENT_UNITS = 1024 * 1024;

type Waiting = {
  readonly resolve: (value: JsonValue) => void;
  readonly reject: (error: ServiceError) => void;
};

/** The calls that wait, by id. It dies with the script, and so do their promises. */
const waiting = new Map<number, Waiting>();

let lastId = 0;
let listening: Host | undefined;

function failure(json: string): ServiceError {
  // SAFETY: the engine writes every failure in this shape (failure_text, engine/services/src/outbox.cc).
  const { code, message } = JSON.parse(json) as { readonly code: string; readonly message: string };

  return new ServiceError(code, message);
}

/** One answer from the engine. A call that was cancelled is not in the table any more, and its answer settles nothing. */
function settle(id: number, ok: boolean, json: string): void {
  const call = waiting.get(id);

  if (call === undefined) return;
  waiting.delete(id);

  if (!ok) {
    call.reject(failure(json));

    return;
  }

  // SAFETY: what JSON.parse gives is a JsonValue.
  call.resolve(JSON.parse(json) as JsonValue);
}

/** What a turn brings, in order, as four plain arguments each: the engine's JS runtimes have no arrays. */
function deliver(...fields: readonly (string | number)[]): void {
  for (let at = 0; at + 3 < fields.length; at += 4) {
    // "event" is for what a service says by itself; no service does yet.
    if (fields[at] === "answer") settle(Number(fields[at + 1]), fields[at + 2] === 1, String(fields[at + 3]));
  }
}

/** Asks the host for answers, at the first call: a script that uses no service leaves no callback. */
function hostForCalls(): Host | undefined {
  const host = installedHost();

  if (host !== undefined && listening !== host) {
    host.onAnswers(deliver);
    listening = host;
  }

  return host;
}

/** Hands the call to the host: 0, or the number of its refusal. */
function send(id: number, service: string, method: string, args: string): number {
  const host = hostForCalls();

  if (host === undefined) return UNSUPPORTED;

  return args.length > MAX_ARGUMENT_UNITS ? ARGUMENTS_TOO_LARGE : host.serviceCall(id, service, method, args);
}

function argumentText(args: readonly unknown[]): string | ServiceError {
  try {
    return JSON.stringify(args);
  } catch (error) {
    return new ServiceError("bad_arguments", `the arguments cannot be JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function start(service: string, method: string, args: readonly unknown[], call: Waiting): number {
  lastId += 1;
  const id = lastId;
  const text = argumentText(args);

  if (text instanceof ServiceError) {
    call.reject(text);

    return id;
  }

  const [code, reason] = REFUSALS[send(id, service, method, text) - 1] ?? [];

  if (code === undefined) waiting.set(id, call);
  else call.reject(new ServiceError(code, `${service}.${method}: ${reason ?? code}`));

  return id;
}

function cancel(id: number): void {
  const call = waiting.get(id);

  if (call === undefined) return;
  waiting.delete(id);
  installedHost()?.serviceCancel(id);
  call.reject(new ServiceError("cancelled", "the call was cancelled"));
}

function callService(service: string, method: string, args: readonly unknown[]): ServiceCall<JsonValue> {
  let id = 0;

  const answer = new Promise<JsonValue>((resolve, reject) => {
    id = start(service, method, args, { resolve, reject });
  });

  return Object.assign(answer, { cancel: () => cancel(id) });
}

/** The names of the methods of T that give a ServiceCall. */
type MethodOf<T> = { [K in keyof T]: T[K] extends (...args: never) => Promise<infer _Answer> ? K : never }[keyof T] & string;

/**
 * The client of a C++ service: an object with the methods named, each of which gives a ServiceCall. T is the app's own description
 * of the service, and nothing checks an answer against it. The list is there so that no other name becomes a call; an object that
 * answered every name would have a `then`, and awaiting it would call a method of that name.
 */
export function service<T>(name: string, methods: readonly MethodOf<T>[]): T {
  const client: Record<string, (...args: readonly unknown[]) => ServiceCall<JsonValue>> = {};

  for (const method of methods) {
    if (method === "then") throw new TypeError(`service ${name}: a method cannot be named "then", or the service would be taken for a promise`);
    client[method] = (...args) => callService(name, method, args);
  }

  // SAFETY: the object has every method the caller listed, and the caller's T is what says what they take and give.
  return Object.freeze(client) as T;
}
