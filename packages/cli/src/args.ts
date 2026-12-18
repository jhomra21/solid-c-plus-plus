/** What the command line asked for. Parsing never throws: a bad line is a `Refusal` with one message. */

export interface BundleCommand {
  readonly kind: "bundle";
  readonly entry: string;
  readonly out: string | undefined;
  readonly standalone: boolean;
}

export interface DevCommand {
  readonly kind: "dev";
  readonly entry: string;
  readonly web: boolean;
  readonly port: number;
  /** The native host executable; undefined: SCX_HOST, else build/<preset>/bin/scx-app. */
  readonly host: string | undefined;
  /** A folder to keep the bundle in; undefined: a fresh temporary one that is removed at the end. */
  readonly dir: string | undefined;
  /** What follows `--`: handed to the host as it is. */
  readonly hostArgs: readonly string[];
}

export interface Refusal {
  readonly kind: "refusal";
  readonly message: string;
}

export type Command = BundleCommand | DevCommand | Refusal;

export const USAGE = [
  "usage: scx bundle <entry.tsx> [-o out.js] [--standalone]",
  "       scx dev <entry.tsx> [--host PATH] [--dir DIR] [-- host flags]",
  "       scx dev --web <entry.tsx> [--port N]",
].join("\n");

const DEFAULT_PORT = 8080;
const MAX_PORT = 65535;

function refuse(message: string): Refusal {
  return { kind: "refusal", message };
}

/** The value after a flag, or a refusal that names the flag. */
function lacksValue(value: string | undefined): value is undefined {
  return value === undefined || value.startsWith("-");
}

function parseBundle(args: readonly string[]): Command {
  let entry: string | undefined;
  let out: string | undefined;
  let standalone = false;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";

    if (arg === "-o" || arg === "--out") {
      const value = args[index + 1];

      if (lacksValue(value)) return refuse(`${arg} needs a value`);
      out = value;
      index += 1;
    } else if (arg === "--standalone") {
      standalone = true;
    } else if (arg.startsWith("-")) {
      return refuse(`unknown flag ${arg}`);
    } else if (entry === undefined) {
      entry = arg;
    } else {
      return refuse(`one entry file, not also ${arg}`);
    }
  }

  return entry === undefined ? refuse("scx bundle needs an entry file") : { kind: "bundle", entry, out, standalone };
}

interface DevDraft {
  entry: string | undefined;
  web: boolean;
  port: number;
  host: string | undefined;
  dir: string | undefined;
}

/** Applies one flag that takes a value; the refusal when it cannot, undefined when it did. */
function applyDevValue(draft: DevDraft, flag: string, value: string | undefined): Refusal | undefined {
  if (lacksValue(value)) return refuse(`${flag} needs a value`);

  if (flag === "--port") {
    const port = Number(value);

    if (!Number.isInteger(port) || port < 0 || port > MAX_PORT) return refuse(`--port expects 0 to ${MAX_PORT}, not "${value}"`);
    draft.port = port;
  } else if (flag === "--host") {
    draft.host = value;
  } else if (flag === "--dir") {
    draft.dir = value;
  } else {
    return refuse(`unknown flag ${flag}`);
  }

  return undefined;
}

/** Reads the flags and the entry of `scx dev` into the draft; the refusal when one is wrong. */
function readDevArgs(draft: DevDraft, own: readonly string[]): Refusal | undefined {
  for (let index = 0; index < own.length; index += 1) {
    const arg = own[index] ?? "";

    if (arg === "--web") {
      draft.web = true;
    } else if (arg.startsWith("-")) {
      const refused = applyDevValue(draft, arg, own[index + 1]);

      if (refused !== undefined) return refused;
      index += 1;
    } else if (draft.entry === undefined) {
      draft.entry = arg;
    } else {
      return refuse(`one entry file, not also ${arg}`);
    }
  }

  return undefined;
}

function parseDev(args: readonly string[]): Command {
  const draft: DevDraft = { entry: undefined, web: false, port: DEFAULT_PORT, host: undefined, dir: undefined };
  const split = args.indexOf("--");
  const own = split === -1 ? args : args.slice(0, split);
  const hostArgs = split === -1 ? [] : args.slice(split + 1);

  const refused = readDevArgs(draft, own);

  if (refused !== undefined) return refused;

  if (draft.entry === undefined) return refuse("scx dev needs an entry file");

  if (draft.web && (draft.host !== undefined || hostArgs.length > 0)) return refuse("--web has no native host: --host and host flags do not apply");

  return { kind: "dev", entry: draft.entry, web: draft.web, port: draft.port, host: draft.host, dir: draft.dir, hostArgs };
}

export function parseArgs(args: readonly string[]): Command {
  const [command, ...rest] = args;

  if (command === "bundle") return parseBundle(rest);

  if (command === "dev") return parseDev(rest);

  return refuse(command === undefined ? "no command" : `unknown command ${command}`);
}
