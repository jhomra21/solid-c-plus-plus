import { host } from "@anomaly/tear/mbt";

import { EditProgram, isBuilt } from "../../e2e/edit-cli.ts";
import { ROOT } from "./root.ts";

import type { Operation, Seen, Target } from "../../e2e/edit-cli.ts";

/**
 * scx-edit-cli as the hosts of the model `edit`: one process for each side and all runs, because a WebAssembly one takes long to start.
 * Each run starts a new field. A program that ended is started again for the next run, so that one crash is
 * the failure of one run.
 */

const programs = new Map<Target, EditProgram>();

function programOf(target: Target): EditProgram {
  const running = programs.get(target) ?? new EditProgram(target);

  programs.set(target, running);

  return running;
}

async function send(target: Target, operation: Operation): Promise<readonly Seen[]> {
  try {
    return await programOf(target).run([operation]);
  } catch (error) {
    programs.delete(target);
    throw error;
  }
}

function editHost(target: Target) {
  return host<{ seen: Seen[] }, Operation, null, readonly Seen[]>({
    open: async () => {
      process.chdir(ROOT);
      await send(target, { op: "open" });

      return { seen: [] };
    },
    act: async (app, operation) => {
      process.chdir(ROOT);

      app.seen.push(...(await send(target, operation)));

      return null;
    },
    observe: (app) => [...app.seen],
    close: () => {},
  });
}

process.chdir(ROOT);

const TARGETS: readonly Target[] = (["native", "wasm"] as const).filter(isBuilt);

// Only the Linux job of CI has no native build. Elsewhere a missing one would leave the rules to WebAssembly alone, unseen.
if (process.platform !== "linux" && !TARGETS.includes("native")) throw new Error("scx-edit-cli is not built (run `bun run build`)");

if (TARGETS.length === 0) throw new Error("scx-edit-cli is not built (run `bun run build wasm-release`)");

export const EDIT_HOSTS = Object.fromEntries(TARGETS.map((target) => [target, editHost(target)] as const));

export const EDIT_SIDES: readonly string[] = TARGETS;
