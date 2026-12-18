import { existsSync, statSync } from "node:fs";
import { basename, extname, resolve } from "node:path";

import { buildApp } from "../../solid/bundle.ts";
import { describeFailure } from "./build.ts";

import type { BuiltScript } from "../../solid/bundle.ts";
import type { BundleCommand } from "./args.ts";

/** `scx bundle`: the entry as one script the engine evaluates. Exit 0; 1 when the build fails; 2 when the line is refused. */
export async function bundle(command: BundleCommand): Promise<number> {
  const entry = resolve(command.entry);

  if (!existsSync(entry) || !statSync(entry).isFile()) {
    console.error(`scx bundle: ${command.entry} is not a file`);

    return 2;
  }

  const out = resolve(command.out ?? `${basename(entry, extname(entry))}.bundle.js`);
  let built: BuiltScript;

  try {
    built = await buildApp(entry, command.standalone ? "standalone" : "app");
  } catch (error) {
    console.error(`scx bundle: the build failed\n${describeFailure(error instanceof Error ? error : String(error))}`);

    return 1;
  }

  try {
    const bytes = await Bun.write(out, built.script);

    console.log(`${out}: ${bytes} bytes`);
  } catch (error) {
    console.error(`scx bundle: cannot write ${out}: ${describeFailure(error instanceof Error ? error : String(error))}`);

    return 2;
  }

  return 0;
}
