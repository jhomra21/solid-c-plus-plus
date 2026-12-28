/**
 * `--drive` (tear T1, D-63): the failure list is "Failure list: --drive and the planted bugs" in engine/scx/README.md, rows 24 to 33,
 * written before the code. The case names:
 *  24. Conflicting flags exit 2. [drive-flag-conflicts]
 *  25. A bad line is one error line and the run goes on. [drive-bad-line]
 *  26. A failed step is one error line and the run goes on. [drive-failed-step]
 *  27. End of input in every shape. [drive-eof]
 *  28. Each reply is written and flushed before the next line is read. [drive-reply-order]
 *  29. call of a missing, throwing or non-function name. [drive-call]
 *  30. state says what is true. [drive-state-honest]
 *  31. tap.json fed line by line equals --script tap.json. [drive-equals-script]
 *  32. A very long line. [drive-long-line]
 *  33. SCX_PLANT_BUG with no planted bugs, or an unknown plant. [plant-env-refused]
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { bundleApp } from "../../packages/solid/bundle.ts";

import { binary, DEFAULT_BACKEND } from "./js.ts";

/** Outputs sit in artifacts/e2e/drive/. The host is scx-app with a Solid bundle; the tap script is Phase 1's tap.json. */
const DIRECTORY = join("artifacts", "e2e", "drive");
const HELLO = join(DIRECTORY, "hello.js");
const TIMER = join(DIRECTORY, "timer.js");
const TAP = join("tools", "e2e", "fixtures", "hello-script", "tap.json");
const TIMEOUT_MS = 60_000;

/** A reply line of --drive or --script: the fields the cases read. */
type Line = { readonly type?: string; readonly n?: number; readonly message?: string; readonly treeHash?: string; readonly sha256?: string; readonly size?: readonly number[]; readonly damage?: string; readonly kept?: boolean; readonly key?: string | null; readonly id?: number | null; readonly handlers?: number | null; readonly jsEntries?: number | null };

type Done = { readonly code: number | null; readonly out: string; readonly err: string; readonly lines: readonly Line[] };

function parse(out: string): Line[] {
  // SAFETY: --drive and --script print one JSON object per line (engine/scx/src/drive.cc, the script machine).
  return out.split(/\r?\n/u).filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as Line);
}

async function drive(args: readonly string[], input: string | Uint8Array, env: Readonly<Record<string, string>> = {}): Promise<Done> {
  const child = Bun.spawn([binary("scx-app", DEFAULT_BACKEND), "--drive", ...args], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
  const timer = setTimeout(() => child.kill(), TIMEOUT_MS);

  void child.stdin.write(input);
  void child.stdin.end();
  const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  clearTimeout(timer);

  return { code, out, err, lines: parse(out) };
}

const hello = ["--bundle", HELLO];

beforeAll(async () => {
  mkdirSync(DIRECTORY, { recursive: true });
  await bundleApp(join("examples", "hello", "app.tsx"), HELLO);
  await bundleApp(join("tools", "e2e", "fixtures", "timers", "fill-timer.tsx"), TIMER);
}, TIMEOUT_MS);

describe("--drive", () => {
  test("[drive-flag-conflicts] each conflicting flag exits 2 and names both", async () => {
    for (const flag of [["--script", "x.json"], ["--snap", "x.png"], ["--tree", "x.json"], ["--hit", "1,1"], ["--after-snap", "x.png"], ["--after-tree", "x.json"], ["--bench-updates", "2"], ["--frames", "3"]]) {
      const run = await drive([...hello, ...flag], "");

      expect(run.code).toBe(2);
      expect(run.err).toContain("--drive");
      expect(run.err).toContain(flag[0] ?? "");
    }
  }, TIMEOUT_MS);

  test("[drive-bad-line] a bad line is one error line with its number, and the run goes on and ends 1", async () => {
    const run = await drive(hello, 'not json\n[1]\n{}\n{"step":"nope"}\n{"step":"state","x":1}\n{"step":"pointer"}\n{"step":"state"}\n');

    expect(run.code).toBe(1);
    expect(run.lines.map((line) => line.type)).toEqual(["error", "error", "error", "error", "error", "error", "state"]);
    expect(String(run.lines[0]?.message)).toContain("line 1");
    expect(String(run.lines[4]?.message)).toContain('"x"');
  }, TIMEOUT_MS);

  test("[drive-failed-step] a failed step is one error line, and the tree stays as it was", async () => {
    const run = await drive(hello, '{"step":"state"}\n{"step":"assert","key":"nokey","text":"x"}\n{"step":"pointer","action":"tap","key":"nokey"}\n{"step":"state"}\n');

    expect(run.code).toBe(1);
    expect(run.lines.map((line) => line.type)).toEqual(["state", "error", "error", "state"]);
    expect(run.lines[0]?.treeHash).toBe(run.lines[3]?.treeHash);
    expect(String(run.lines[1]?.message)).toContain("nokey");
  }, TIMEOUT_MS);

  test("[drive-eof] no input, a last line with no newline, CRLF and blank lines", async () => {
    const none = await drive(hello, "");

    expect(none.code).toBe(0);
    expect(none.out).toBe("");
    const last = await drive(hello, '{"step":"state"}');

    expect(last.code).toBe(0);
    expect(last.lines).toHaveLength(1);
    const crlf = await drive(hello, '\r\n{"step":"state"}\r\n\n  \n{"step":"state"}\r\n');

    expect(crlf.code).toBe(0);
    expect(crlf.lines.map((line) => line.n)).toEqual([1, 2]);
  }, TIMEOUT_MS);

  test("[drive-reply-order] a host that sends one line and waits gets one reply before it sends the next", async () => {
    const child = Bun.spawn([binary("scx-app", DEFAULT_BACKEND), "--drive", ...hello], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    const timer = setTimeout(() => child.kill(), TIMEOUT_MS);

    try {
      for (const n of [1, 2, 3]) {
        void child.stdin.write('{"step":"state"}\n');
        void child.stdin.flush();

        while (!buffered.includes("\n")) {
          const chunk = await reader.read();

          if (chunk.done) throw new Error("scx-app ended while a reply was awaited");
          buffered += decoder.decode(chunk.value, { stream: true });
        }

        const line = buffered.slice(0, buffered.indexOf("\n"));

        buffered = buffered.slice(buffered.indexOf("\n") + 1);
        expect(JSON.parse(line).n).toBe(n);
      }
    } finally {
      clearTimeout(timer);
      void child.stdin.end();
      await child.exited;
    }
  }, TIMEOUT_MS);

  test("[drive-call] a missing or non-function name and a call on no name are error lines", async () => {
    const run = await drive(hello, '{"step":"call","fn":"nothing"}\n{"step":"call","fn":"Math"}\n{"step":"call","fn":""}\n{"step":"call"}\n');

    expect(run.code).toBe(1);
    expect(run.lines.map((line) => line.type)).toEqual(["error", "error", "error", "error"]);
    expect(run.err).toContain("nothing");
  }, TIMEOUT_MS);

  test("[drive-state-honest] a timer due is reported, and it runs only when the clock moves", async () => {
    const run = await drive(["--bundle", TIMER], '{"step":"state"}\n{"step":"wait","ms":399}\n{"step":"state"}\n{"step":"wait","ms":1}\n{"step":"state"}\n');
    const states = run.lines.filter((line) => line.type === "state");

    expect(run.code).toBe(0);
    expect(states[0]).toMatchObject({ timers: 1, nextTimer: 400, clock: 0, pendingBatch: false });
    expect(states[1]).toMatchObject({ timers: 1, nextTimer: 400, clock: 399 });
    expect(states[2]).toMatchObject({ timers: 0, nextTimer: null, clock: 400, pendingBatch: false });
    expect(states[0]?.treeHash).toBe(states[1]?.treeHash);
    expect(states[2]?.treeHash).not.toBe(states[1]?.treeHash);
  }, TIMEOUT_MS);

  test("[drive-equals-script] tap.json fed line by line gives the same step lines, trace and tree as --script", async () => {
    const steps: object[] = JSON.parse(readFileSync(TAP, "utf8"));
    const names = ["script", "drive"];
    const paths = (name: string) => ({ trace: join(DIRECTORY, `${name}.trace.jsonl`), tree: join(DIRECTORY, `${name}.tree.json`) });
    // The script's tree and snap steps write where the file says; the run writes its final tree where --tree says.
    mkdirSync(join("artifacts", "e2e", "hello-script"), { recursive: true });
    const ran: Done[] = [];

    for (const name of names) {
      ran.push(await (async () => {
        const { trace, tree } = paths(name);

        if (name === "script") {
          const child = Bun.spawn([binary("scx-app", DEFAULT_BACKEND), ...hello, "--script", TAP, "--trace", trace, "--tree", tree], { stdout: "pipe", stderr: "pipe" });
          const [out, , code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

          return { code, out, err: "", lines: parse(out) };
        }

        const input = `${steps.map((step) => JSON.stringify(step)).join("\n")}\n${JSON.stringify({ step: "tree", path: tree })}\n`;

        return drive([...hello, "--trace", trace], input);
      })());
    }

    const stepLines = (done: { readonly lines: readonly Line[] }) => done.lines.filter((line) => line.type === "step").slice(0, steps.length);

    expect(ran[0]?.code).toBe(0);
    expect(ran[1]?.code).toBe(0);
    expect(stepLines(ran[1] ?? { lines: [] })).toEqual(stepLines(ran[0] ?? { lines: [] }));
    expect(readFileSync(paths("drive").tree, "utf8")).toBe(readFileSync(paths("script").tree, "utf8"));
    expect(readFileSync(paths("drive").trace, "utf8")).toBe(readFileSync(paths("script").trace, "utf8"));
  }, TIMEOUT_MS);

  test("[drive-long-line] a line over 16 MiB and a line of NUL bytes are error lines and the run goes on", async () => {
    const huge = new Uint8Array(17 * 1024 * 1024).fill(0x61);
    const nul = new Uint8Array(1000);
    const input = Buffer.concat([huge, Buffer.from("\n"), nul, Buffer.from('\n{"step":"state"}\n')]);
    const run = await drive(hello, input);

    expect(run.code).toBe(1);
    expect(run.lines.map((line) => line.type)).toEqual(["error", "error", "state"]);
    expect(String(run.lines[0]?.message)).toContain("longer than");
  }, TIMEOUT_MS);

  test("[plant-env-refused] SCX_PLANT_BUG names no plant, or this build has no planted bugs: exit 2 naming the variable", async () => {
    const unknown = await drive(hello, '{"step":"state"}', { SCX_PLANT_BUG: "no-such-plant" });

    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain("SCX_PLANT_BUG=no-such-plant");
    expect(unknown.err).toContain("dump-text-width");
    const release = Bun.env["SCX_RELEASE_PRESET"];

    if (release !== undefined) {
      const child = Bun.spawn([join("build", release, "bin", process.platform === "win32" ? "scx-app.exe" : "scx-app"), "--drive", ...hello], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_PLANT_BUG: "dump-text-width" } });

      void child.stdin.end();
      const [err, code] = [await child.stderr.text(), await child.exited];

      expect(code).toBe(2);
      expect(err).toContain("no planted bugs");
    }
  }, TIMEOUT_MS);
});

/** The snap and hit steps (tear T2): rows 36 to 49 of engine/scx/README.md that need only the hello app. */
describe("--drive snap and hit", () => {
  test("[snap-hash-is-pixels] the hash is the SHA-256 of the raw pixels the same step wrote, and an unchanged tree hashes the same", async () => {
    const raw = join(DIRECTORY, "snap.raw");
    const run = await drive(hello, `{"step":"snap","raw":${JSON.stringify(raw)}}\n{"step":"snap"}\n`);
    const bytes = readFileSync(raw);
    const [width, height] = run.lines[0]?.size ?? [0, 0];

    expect(run.code).toBe(0);
    expect(bytes.length).toBe(width! * height! * 4);
    expect(run.lines[0]?.sha256).toBe(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
    expect(run.lines[1]?.sha256).toBe(run.lines[0]?.sha256);
  }, TIMEOUT_MS);

  test("[snap-cold-honest] cold forgets the kept frame and a later snap keeps it; cull false gives the same bytes here", async () => {
    const run = await drive(hello, '{"step":"snap"}\n{"step":"snap"}\n{"step":"snap","cold":true}\n{"step":"snap","cull":false}\n');

    expect(run.code).toBe(0);
    expect(run.lines.map((line) => [line.damage, line.kept])).toEqual([["whole", false], ["incremental", true], ["whole", false], ["full", true]]);
    expect(new Set(run.lines.map((line) => line.sha256)).size).toBe(1);
  }, TIMEOUT_MS);

  test("[snap-bad-field] an unknown field and a non-boolean are error lines, and the run goes on", async () => {
    const run = await drive(hello, '{"step":"snap","bogus":1}\n{"step":"snap","cold":1}\n{"step":"state"}\n');

    expect(run.code).toBe(1);
    expect(run.lines.map((line) => line.type)).toEqual(["error", "error", "state"]);
    expect(String(run.lines[0]?.message)).toContain("bogus");
    expect(String(run.lines[1]?.message)).toContain("cold");
  }, TIMEOUT_MS);

  test("[snap-no-adapter] no GPU adapter is an error line and the tree steps still work", async () => {
    const run = await drive(hello, '{"step":"snap"}\n{"step":"state"}\n', { SCX_GPU_ADAPTER: "none" });

    expect(run.code).toBe(1);
    expect(run.lines.map((line) => line.type)).toEqual(["error", "state"]);
    expect(String(run.lines[0]?.message)).toContain("no GPU adapter");
  }, TIMEOUT_MS);

  test("[snap-one-device] 20 snaps in one process print one adapter line", async () => {
    const run = await drive([...hello, "--size", "320x200"], '{"step":"snap","cold":true}\n'.repeat(20));

    expect(run.code).toBe(0);
    expect(run.err.split("\n").filter((line) => line.includes("adapter"))).toHaveLength(1);
  }, TIMEOUT_MS);

  test("[snap-keeps-state] a snap changes nothing state reads", async () => {
    const run = await drive(hello, '{"step":"state"}\n{"step":"snap"}\n{"step":"state"}\n');
    const [before, , after] = run.lines;

    expect(after).toEqual({ ...before, n: 3 });
  }, TIMEOUT_MS);

  test("[hit-equals-flag] hit gives what --hit gives, and a bad field is an error line", async () => {
    const run = await drive(hello, '{"step":"hit","x":10,"y":10}\n{"step":"hit","x":5000,"y":5000}\n{"step":"hit","x":"a","y":1}\n{"step":"hit","y":1}\n');
    const flag = Bun.spawn([binary("scx-app", DEFAULT_BACKEND), ...hello, "--hit", "10,10"], { stdout: "pipe", stderr: "pipe" });
    // SAFETY: --hit prints one JSON object, the same fields as the hit step.
    const printed = JSON.parse(await new Response(flag.stdout).text()) as Line;

    expect(run.lines.map((line) => line.type)).toEqual(["hit", "hit", "error", "error"]);
    expect([run.lines[0]?.key, run.lines[0]?.id]).toEqual([printed.key, printed.id]);
    expect([run.lines[1]?.key, run.lines[1]?.id]).toEqual([null, null]);
    expect(String(run.lines[2]?.message)).toContain('"x"');
  }, TIMEOUT_MS);

  test("[drive-js-entries] a wait or a tap with nothing to do enters JS zero times, and a timer or a press enters it", async () => {
    const run = await drive(["--bundle", TIMER], '{"step":"state"}\n{"step":"wait","ms":399}\n{"step":"state"}\n{"step":"wait","ms":1}\n{"step":"state"}\n');
    const entries = run.lines.filter((line) => line.type === "state").map((line) => line.jsEntries ?? -1);

    expect(run.code).toBe(0);
    expect(entries[1]).toBe(entries[0]);
    expect(entries[2]).toBeGreaterThan(entries[1] ?? 0);

    const taps = await drive(hello, '{"step":"state"}\n{"step":"pointer","action":"tap","x":5,"y":5}\n{"step":"state"}\n{"step":"pointer","action":"tap","key":"switch"}\n{"step":"state"}\n');
    const states = taps.lines.filter((line) => line.type === "state");
    const [mounted, missed, pressed] = states.map((line) => line.jsEntries ?? -1);

    console.log(`[drive-js-entries] a tap on nothing entered JS ${missed! - mounted!} time(s), a tap on a Pressable ${pressed! - missed!}`);
    expect(taps.code).toBe(0);
    expect(missed! - mounted!).toBe(0);
    expect(pressed! - missed!).toBeGreaterThan(0);
    expect(states[2]?.treeHash).not.toBe(states[1]?.treeHash);
    expect(states[2]).toMatchObject({ pendingBatch: false });
  }, TIMEOUT_MS);

  test("[drive-js-entries-cpp] a C++ app reports no count", async () => {
    const child = Bun.spawn([binary("scx-hello", DEFAULT_BACKEND), "--drive"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });

    void child.stdin.write('{"step":"state"}\n');
    void child.stdin.end();
    const out = await child.stdout.text();

    await child.exited;
    expect(parse(out)[0]?.jsEntries).toBeNull();
  }, TIMEOUT_MS);

  test("[state-handlers] a JS app has no handler table", async () => {
    const run = await drive(hello, '{"step":"state"}\n');

    expect(run.lines[0]?.handlers).toBeNull();
  }, TIMEOUT_MS);
});
