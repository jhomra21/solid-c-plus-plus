import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { page, SITE } from "../../../tools/web/build.ts";
import { startServer } from "../../../tools/web/serve.ts";
import { describeFailure } from "./build.ts";
import { DevSession } from "./session.ts";

import type { DevCommand } from "./args.ts";

/**
 * `scx dev --web <entry>`: serves build/web (bun run web:build) with the entry as the page's app. The page asks the server which
 * generation of the script it is on and reloads when it changes; every response is Cache-Control: no-store, so the reload gets the
 * new script and not a cached one (plans/phase-2-design.md section 5, M6). Runs until it is stopped; 2 when it could not start.
 */
export async function devWeb(command: DevCommand): Promise<number> {
  const entry = resolve(command.entry);

  if (!existsSync(entry)) {
    console.error(`scx dev: ${command.entry} does not exist`);

    return 2;
  }

  if (!existsSync(SITE)) {
    console.error(`scx dev: ${SITE} does not exist: run bun run web:build`);

    return 2;
  }

  let generation = 1;
  let script = "";

  const session = new DevSession(entry, (bytes) => {
    script = new TextDecoder().decode(bytes);
    generation += 1;

    return Promise.resolve();
  });

  try {
    await session.first();
  } catch (error) {
    console.error(`scx dev: the first build failed\n${describeFailure(error instanceof Error ? error : String(error))}`);

    return 2;
  }

  const html = page("dev");

  const server = startServer(command.port, SITE, {
    generation: () => generation,
    files: new Map([
      ["/dev.html", () => ({ body: html, type: "text/html; charset=utf-8" })],
      ["/apps/dev.js", () => ({ body: script, type: "text/javascript; charset=utf-8" })],
    ]),
  });

  console.log(`scx dev: http://127.0.0.1:${server.port}/dev.html`);
  session.start();

  await new Promise<void>((done) => {
    process.once("SIGINT", done);
    process.once("SIGTERM", done);
  });

  session.stop();
  await server.stop(true);

  return 0;
}
