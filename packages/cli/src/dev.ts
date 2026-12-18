import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describeFailure } from "./build.ts";
import { DevSession } from "./session.ts";
import { BundleSink } from "./sink.ts";

import type { DevCommand } from "./args.ts";

/** The host `scx dev` runs: --host, SCX_HOST, or the generic app host of the preset the E2E tests use (SCX_PRESET). */
function hostPath(command: DevCommand): string {
  if (command.host !== undefined) return resolve(command.host);
  const given = Bun.env["SCX_HOST"];

  if (given !== undefined && given !== "") return resolve(given);
  const preset = Bun.env["SCX_PRESET"] ?? (process.platform === "win32" ? "win-debug" : "mac-debug");

  return resolve("build", preset, "bin", process.platform === "win32" ? "scx-app.exe" : "scx-app");
}

function refuse(message: string): number {
  console.error(`scx dev: ${message}`);

  return 2;
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

/**
 * `scx dev <entry>`: builds the entry, starts the native host on it with --dev, and rebuilds on every save. A new script is
 * written by temp file and rename; the host sees the changed file and reloads into the same window (D-61). The host ends when this
 * process does, by itself (--dev-parent), and this process ends when the host's window is closed. Exit: the host's code; 2 when it
 * could not start.
 */
export async function dev(command: DevCommand): Promise<number> {
  const entry = resolve(command.entry);
  const host = hostPath(command);

  if (!isFile(entry)) return refuse(`${command.entry} is not a file`);

  if (!isFile(host)) return refuse(`the host ${host} is not built: run bun run build, or give --host`);

  const dir = command.dir === undefined ? mkdtempSync(join(tmpdir(), "scx-dev-")) : resolve(command.dir);
  const sink = new BundleSink(join(dir, "app.js"));
  const session = new DevSession(entry, (script) => sink.write(script));

  const cleanup = (): void => {
    session.stop();
    sink.remove();

    if (command.dir === undefined) rmSync(dir, { recursive: true, force: true });
  };

  mkdirSync(dir, { recursive: true });

  try {
    await session.first();
  } catch (error) {
    cleanup();

    return refuse(`the first build failed\n${describeFailure(error instanceof Error ? error : String(error))}`);
  }

  console.log(`scx dev: ${sink.path}`);

  const child = Bun.spawn([host, "--bundle", sink.path, "--dev", "--dev-parent", String(process.pid), ...command.hostArgs], {
    stdio: ["inherit", "inherit", "inherit"],
  });

  console.log(`scx dev: host pid ${child.pid}`);

  const stop = (): void => {
    child.kill();
  };

  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  session.start();

  const code = await child.exited;

  cleanup();

  return code;
}
