import { ROOT } from "./root.ts";
import { BACKENDS } from "../../e2e/js.ts";
import { inputAppBundle } from "./bundle.ts";
import { nativeMissing } from "./native.ts";
import { openNativeSession, openWasmSession } from "./session.ts";

import { host } from "@anomaly/tear/mbt";

import type { Backend } from "../../e2e/js.ts";
import type { InputSpec } from "../gen/input-spec.ts";
import type { Session, Step, View } from "./session.ts";

/**
 * The hosts of the input and timer models (tools/tear, T3): one per side this machine can run, WebAssembly in this process and each
 * native backend as a `scx-app --drive` child. Every host takes the same actions: `mount` (starts the app with the spec) and
 * `steps` (the steps of the script format, or a call). Its snapshot at quiet is a View (hosts/session.ts) or, before the mount, nothing.
 *
 * Ways it can fail: a native binary that is not built is not a host (its name is in the list of what was skipped); a step that the
 * host cannot run fails the trial with the host's message, and the session is closed on the way out so no child stays.
 */

export type HostAction = { readonly op: "mount"; readonly spec: InputSpec } | { readonly op: "steps"; readonly steps: readonly Step[] };

export type Snap = { readonly mounted: false } | { readonly mounted: true; readonly view: View };

type App = { session: Session | undefined };


function inputHost(open: (bundle: string, specJson: string) => Promise<Session>) {
  return host<App, HostAction, null, Snap>({
    open: () => {
      process.chdir(ROOT);

      return { session: undefined };
    },
    act: async (app, action) => {
      process.chdir(ROOT);

      if (action.op === "mount") {
        app.session = await open(await inputAppBundle(), JSON.stringify(action.spec));

        return null;
      }

      if (app.session === undefined) throw new Error("steps before the mount");
      await app.session.run(action.steps);

      return null;
    },
    observe: async (app): Promise<Snap> => (app.session === undefined ? { mounted: false } : { mounted: true, view: await app.session.view() }),
    close: async (app) => {
      await app.session?.close();
    },
  });
}

/** The backends of this machine that have a binary. */
export const NATIVE: readonly Backend[] = BACKENDS.filter((backend) => nativeMissing(backend) === undefined);

/** Every side: the name is the key of the host and what a failure calls it. */
export const HOSTS = Object.fromEntries([
  ["wasm", inputHost((bundle, specJson) => openWasmSession(bundle, specJson))],
  ...NATIVE.map((backend) => [`native-${backend.name}`, inputHost((bundle, specJson) => openNativeSession(backend, bundle, specJson))] as const),
]);

export const SIDES: readonly string[] = Object.keys(HOSTS);
