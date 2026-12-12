import { parseArgs } from "node:util";

import type { BenchOptions } from "./types.ts";

const USAGE = `usage: bun run bench -- --label <name> --exe <path> [--args <app args...>] [--env K=V]...
  --profile <text>        build profile, recorded as given (for example "perf" or "win-release")
  --expect-logical <WxH>  the window's client size in points; a mismatch fails a guard
  --runs <n>              steady runs for memory and idle CPU (default 5)
  --launch-runs <n>       launch runs under PresentMon (default 20)
  --settle <s>            seconds after process start before memory is read (default 8, as measure.ps1)
  --idle <s>              seconds of no input measured for idle CPU (default 10)
  --ship <path>...        extra files the app loads at run time (fonts, assets, a JS bundle)
  --probe-env K=V         extra environment for one unmeasured run that only reads the adapter's name
  --adapter-note <text>   free text stored with the adapter line
  --quiet-max <percent>   wait for the machine's total CPU to fall under this before each run (default 15)
  --pixel-bg <RRGGBB>     turns on the pixel-sampled launch: the page's background colour
  --pixel-text <RRGGBB>   the label's colour (required with --pixel-bg)
  --pixel-region <a,b,c,d> label region in points from the client centre: left,top,right,bottom (default -50,-29,50,-9)
  --pixel-runs <n>        pixel-sampled launches (default 20)
  --title-bar <points>    macOS: height of the window's title bar, 0 for none (default 32, scx's titled window)
  --no-presentmon         skip launch time and present counts
  --allow-debug           do not refuse a debug build
  --commit <sha>          the project's commit (default: git rev-parse HEAD at the exe, with -dirty)
  --name <text>           the project's name (default: the git folder's name)
  --out <dir>             output folder (default artifacts/bench/<label>)
Everything after --args goes to the app unchanged.`;

function environment(pairs: readonly string[]) {
  return Object.fromEntries(
    pairs.map((pair): [string, string] => {
      const split = pair.indexOf("=");

      if (split <= 0) throw new Error(`--env expects K=V, got ${pair}`);

      return [pair.slice(0, split), pair.slice(split + 1)];
    }),
  );
}

function positive(text: string | undefined, fallback: number, name: string): number {
  const value = text === undefined ? fallback : Number(text);

  if (!Number.isFinite(value) || value < 0) throw new Error(`--${name} expects a number, got ${text}`);

  return value;
}

function parseFlags(own: readonly string[]) {
  return parseArgs({
    args: [...own],
    strict: true,
    options: {
      label: { type: "string" },
      exe: { type: "string" },
      env: { type: "string", multiple: true },
      "probe-env": { type: "string", multiple: true },
      profile: { type: "string" },
      "expect-logical": { type: "string" },
      runs: { type: "string" },
      "launch-runs": { type: "string" },
      settle: { type: "string" },
      idle: { type: "string" },
      ship: { type: "string", multiple: true },
      "adapter-note": { type: "string" },
      "quiet-max": { type: "string" },
      "no-presentmon": { type: "boolean" },
      "allow-debug": { type: "boolean" },
      commit: { type: "string" },
      name: { type: "string" },
      out: { type: "string" },
      "pixel-bg": { type: "string" },
      "pixel-text": { type: "string" },
      "pixel-region": { type: "string" },
      "pixel-runs": { type: "string" },
      "title-bar": { type: "string" },
    },
  }).values;
}

type Flags = ReturnType<typeof parseFlags>;

function numbersOf(values: Flags) {
  return {
    runs: positive(values.runs, 5, "runs"),
    launchRuns: positive(values["launch-runs"], 20, "launch-runs"),
    settleSeconds: positive(values.settle, 8, "settle"),
    idleSeconds: positive(values.idle, 10, "idle"),
    quietMaxPercent: positive(values["quiet-max"], 15, "quiet-max"),
  };
}

function textsOf(values: Flags, label: string) {
  return {
    profile: values.profile ?? "unspecified",
    expectLogical: values["expect-logical"] ?? "",
    adapterNote: values["adapter-note"] ?? "",
    outDir: values.out ?? `artifacts/bench/${label}`,
    projectCommit: values.commit ?? "",
    projectName: values.name ?? "",
  };
}

function colorOf(text: string, name: string): number {
  if (!/^[0-9a-f]{6}$/iu.test(text)) throw new Error(`--${name} expects RRGGBB, got ${text}`);

  return Number.parseInt(text, 16);
}

function regionOf(text: string): [number, number, number, number] {
  const [left, top, right, bottom, ...extra] = text.split(",").map(Number);

  if (left === undefined || top === undefined || right === undefined || bottom === undefined || extra.length > 0 || ![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) {
    throw new Error("--pixel-region expects left,top,right,bottom with right > left and bottom > top");
  }

  return [left, top, right, bottom];
}

function pixelOf(values: Flags): BenchOptions["pixel"] {
  const bg = values["pixel-bg"];
  const text = values["pixel-text"];

  if (bg === undefined && text === undefined) return null;

  if (bg === undefined || text === undefined) throw new Error("--pixel-bg and --pixel-text go together");

  return { bg: colorOf(bg, "pixel-bg"), text: colorOf(text, "pixel-text"), region: regionOf(values["pixel-region"] ?? "-50,-29,50,-9") };
}

export function parseOptions(argv: readonly string[]): BenchOptions {
  const marker = argv.indexOf("--args");
  const own = (marker < 0 ? argv : argv.slice(0, marker)).filter((token) => token !== "--");
  const values = parseFlags(own);

  if (values.label === undefined || values.exe === undefined) throw new Error(USAGE);

  return {
    ...numbersOf(values),
    ...textsOf(values, values.label),
    label: values.label,
    exe: values.exe,
    args: marker < 0 ? [] : argv.slice(marker + 1),
    env: environment(values.env ?? []),
    probeEnv: environment(values["probe-env"] ?? []),
    ship: values.ship ?? [],
    allowDebug: values["allow-debug"] ?? false,
    skipPresentMon: values["no-presentmon"] ?? false,
    pixelRuns: positive(values["pixel-runs"], 20, "pixel-runs"),
    pixel: pixelOf(values),
    titleBar: positive(values["title-bar"], 32, "title-bar"),
  };
}
