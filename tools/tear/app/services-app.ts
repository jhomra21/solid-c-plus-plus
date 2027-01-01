import { OpWriter, ServiceError, installedHost, service } from "@scx/solid";

import type { Host, ServiceCall } from "@scx/solid";

/**
 * The app of the model service-settles-once (tools/tear/models/services.tear.ts), run by scx-services-model. It draws nothing. The host
 * calls one function per step, which takes no argument, so the arguments are in the name: scxModel.call.<service>.<method>.<does>,
 * scxModel.cancel.<nth open call>, scxModel.again, scxModel.breakApp. What happens is one JSON line each on the console.
 *
 * A promise hides a second settle, so this also writes down what the engine delivers, before service.ts sees it.
 */

/** One line of the app (the other lines of a run are the program's, see gen/service-checks.ts). */
export type AppLine =
  | { readonly js: "called"; readonly run: number; readonly name: string; readonly id: number; readonly service: string; readonly refusal: number }
  | { readonly js: "delivered"; readonly run: number; readonly id: number; readonly ok: boolean; readonly text: string; readonly waited: boolean }
  | { readonly js: "settled"; readonly run: number; readonly name: string; readonly code: string }
  | { readonly js: "cancelled"; readonly run: number; readonly name: string }
  | { readonly js: "again"; readonly run: number; readonly result: string }
  | { readonly js: "broke"; readonly run: number };

/** What the host writes in front of the bundle. */
export type RunOptions = { readonly run: number; /** Calls made while the script loads. */ readonly boot: number; /** The script then throws. */ readonly fails: boolean };

type Worker = { brief(name: string, does: string): ServiceCall<string>; long(name: string, does: string): ServiceCall<string> };

const SERVICES = ["alpha", "beta", "framed"] as const;
const METHODS = ["brief", "long"] as const;
const WAYS = ["ok", "fails", "throws", "hears"] as const;
const CANCELS = 8;

// SAFETY: the host sets it in front of every bundle (tools/tear/hosts/services-host.ts).
const options = (globalThis as { readonly scxModelRun?: RunOptions }).scxModelRun;

if (options === undefined) throw new Error("services-app: no scxModelRun");

const { run } = options;

function write(line: AppLine): void {
  console.log(JSON.stringify(line));
}

function engineHost(): Host {
  const host = installedHost();

  if (host === undefined) throw new Error("services-app: no host");

  return host;
}

const engine = engineHost();

/** The ids that an answer may still come for, and the last id the host took with what it said. */
const waiting = new Set<number>();
let last = { id: 0, refusal: 0 };

const watched: Host = {
  buffers: () => engine.buffers(),
  flushChunk: () => engine.flushChunk(),
  discardChunks: () => engine.discardChunks(),
  requestFrame: () => engine.requestFrame(),
  measure: (id) => engine.measure(id),
  hitTest: (x, y) => engine.hitTest(x, y),
  onDispatch: (callback) => engine.onDispatch(callback),
  serviceCall: (id, name, method, args) => {
    const refusal = engine.serviceCall(id, name, method, args);

    last = { id, refusal };

    if (refusal === 0) waiting.add(id);

    return refusal;
  },
  serviceCancel: (id) => {
    waiting.delete(id);
    engine.serviceCancel(id);
  },
  onAnswers: (callback) =>
    engine.onAnswers((...fields) => {
      for (let at = 0; at + 3 < fields.length; at += 4) {
        const id = Number(fields[at + 1]);

        write({ js: "delivered", run, id, ok: fields[at + 2] === 1, text: String(fields[at + 3]), waited: waiting.delete(id) });
      }

      callback(...fields);
    }),
};

// The same global that installedHost() reads.
Object.assign(globalThis, { __scx_host: watched });

const open = new Map<string, ServiceCall<string>>();
let made = 0;

function call(name: (typeof SERVICES)[number], method: (typeof METHODS)[number], does: string): void {
  made += 1;
  const own = `${run}/${made}`;
  const answer = service<Worker>(name, METHODS)[method](own, does);

  write({ js: "called", run, name: own, id: last.id, service: name, refusal: last.refusal });
  open.set(own, answer);

  const settled = (code: string): void => {
    open.delete(own);
    write({ js: "settled", run, name: own, code });
  };

  answer.then(
    () => settled("ok"),
    (error) => settled(error instanceof ServiceError ? error.code : String(error)),
  );
}

function cancel(nth: number): void {
  const entry = [...open][nth % Math.max(open.size, 1)];

  if (entry === undefined) return;
  write({ js: "cancelled", run, name: entry[0] });
  entry[1].cancel();
}

/** The id of the last call once more, past our own client, which never does that. */
function again(): void {
  if (last.id === 0) return;
  let result = "taken";

  try {
    result = String(engine.serviceCall(last.id, "alpha", "long", '["again","ok"]'));
  } catch (error) {
    result = error instanceof TypeError ? "TypeError" : String(error);
  }

  write({ js: "again", run, result });
}

/** A batch that the engine must refuse (D-61 Q5). */
function breakApp(): void {
  const writer = new OpWriter(engine);

  write({ js: "broke", run });
  writer.insert(1, 0x00ffffff);
  writer.commit();
  engine.measure(1);
}

const byWay = (name: (typeof SERVICES)[number], method: (typeof METHODS)[number]) => Object.fromEntries(WAYS.map((does) => [does, () => call(name, method, does)]));
const byMethod = (name: (typeof SERVICES)[number]) => Object.fromEntries(METHODS.map((method) => [method, byWay(name, method)]));

Object.assign(globalThis, {
  scxModel: {
    call: Object.fromEntries(SERVICES.map((name) => [name, byMethod(name)])),
    cancel: Object.fromEntries(Array.from({ length: CANCELS }, (_, nth) => [`nth${nth}`, () => cancel(nth)])),
    again,
    breakApp,
  },
});

for (let at = 0; at < options.boot; at += 1) call("alpha", "long", "ok");

if (options.fails) throw new Error("services-app: a bundle that fails to load");
