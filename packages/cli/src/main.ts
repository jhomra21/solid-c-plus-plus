#!/usr/bin/env bun
import { parseArgs, USAGE } from "./args.ts";
import { bundle } from "./bundle.ts";
import { dev } from "./dev.ts";
import { devWeb } from "./dev-web.ts";

/** `scx bundle` and `scx dev` (plans/phase-2-design.md section 5, M6; README.md in this package). */

const command = parseArgs(Bun.argv.slice(2));

if (command.kind === "refusal") {
  console.error(`scx: ${command.message}\n${USAGE}`);
  process.exit(2);
}

const code = command.kind === "bundle" ? await bundle(command) : command.web ? await devWeb(command) : await dev(command);

process.exit(code);
