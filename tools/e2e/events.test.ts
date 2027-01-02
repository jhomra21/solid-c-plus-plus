/**
 * End-to-end test of events reaching JS, of the synchronous reads (`measure`, `hitTest`), and of the refusal path (Phase 2 M3, D-61; engine/js-host,
 * engine/scx JsApp, packages/solid events.ts and props.ts). Written before the code,
 * as D-18 asks: each way this can go wrong, and the case that proves it does not. The 13 rows are
 * the table of plans/phase-2-design.md section 5, M3. A case is titled with its name in brackets,
 * and tools/e2e/failure-list.test.ts fails when a name here has no case, or a case has no name
 * here. Output of every run is kept in artifacts/e2e/events/.
 *
 *  1. An event arrives for a node that was destroyed, or whose slot was reused. A script taps a
 *     node that the previous handler removed: no handler runs, the trace has `eventsDropped` 1
 *     for the dispatch, and a node that took over the recycled slot (a new generation, so another
 *     id) gets nothing. [stale-node]
 *  2. A handler destroys its own node, or the node of a later record in the same dispatch. A
 *     fixture with two overlapping taps in one frame (a burst of two taps): the second record is
 *     dropped, nothing throws, the node is gone once. [handler-destroys]
 *  3. The event buffer fills. A script sends more than 1,024 pointer records in one frame: the
 *     records past the capacity are counted (the trace's `dropped`), the ones that fit run, and the
 *     app still takes a tap afterwards. [buffer-full]
 *  4. JS writes bad cursors into the event header. A fixture corrupts the header through the
 *     `events` view: the engine reports it (one report, stage "events"), resets the buffer, and the
 *     next tap works. No crash, no read past the words. [corrupt-cursors]
 *  5. Memory growth on WebAssembly detaches the events view. `[memory-growth]` in
 *     tools/e2e/wasm.test.ts gains a tap after the growth: the handler still runs, and hitTest and
 *     measure still answer.
 *  6. A handler throws. One report (stage "dispatch"), and the other records of the same dispatch
 *     still run. [handler-throws]
 *  7. A handler is set, changed and removed, and the LISTEN mask drifts from the JS table. A
 *     fixture toggles `onPress` on and off; at each step the the record count of each tap (a node with no
 *     handler makes none) and the handler count agree, and a removed handler leaves no table entry. [listen-drift]
 *  8. The press goes to the wrong node under a clip or a transform. The Phase 1 hit table (HITS in
 *     tools/e2e/clip-transform.test.ts) is run through a Solid twin of each scene, built from the
 *     scene's own tree dump, with `onPress` on every keyed node, at 1x (a script takes no --scale): the
 *     handler that runs is the one of the key the table names. [hit-table-solid]
 *  9. Native and scripted input take different paths. The scripted tap and a real click (a posted
 *     WM_LBUTTONDOWN and WM_LBUTTONUP to the window of `scx-app`, Windows) give the same tree: a
 *     Solid fixture flips its state through `onPress`, with no `scxApp` call. [real-click]
 * 10. A read returns a stale rect. `measure` and `hitTest` called inside a handler right after a
 *     write see the write (the bridge applies and lays out first). [read-after-write]
 * 11. A read in a hot loop goes stale or leaks. A fixture writes and reads 100,000 times in a row (each
 *     answer checked against the write just made): no wrong answer. [reads-pending]
 * 12. A read takes arguments it does not take, or a number that names nothing. A string, an object,
 *     a missing argument: TypeError; a fraction, a negative, NaN, a huge number, Infinity: 0.
 *     [reads-signature]
 13. A refused batch leaves JS ahead of the engine (D-61 Q5). props.ts checks kind and range from
 *     the generated schema and throws at the app's own call site, so an out-of-range or wrong-kind
 *     value never reaches a batch [prop-checks]; an engine refusal (failing/bad-op.tsx) is reported
 *     with its reason, the last good tree stays, the app is marked broken (later writes do
 *     nothing and report once) and nothing is resynced. [rejected-batch]
 *
 * The V8 Fast API variant of these reads was built and measured, then removed (D-61 Q1): the
 * numbers are in docs/decisions.md.
 */
import { describe, expect, test } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { bundleApp } from "../../packages/solid/bundle.ts";
import { PROPS } from "../../schema/generated/schema.ts";
import { PRIMARY, find, readDump, runExecutable } from "./examples.ts";
import { HITS } from "./hits.ts";
import { binary } from "./js.ts";
import { readTrace } from "./script-helpers.ts";

import type { Dump } from "./examples.ts";
import type { TraceLine } from "./script-helpers.ts";

const ROOT = join("artifacts", "e2e", "events");
const FIXTURES = join("tools", "e2e", "fixtures", "events");
const TIMEOUT_MS = 180_000;

mkdirSync(ROOT, { recursive: true });

type Report = { readonly type: string; readonly kind: string; readonly stage: string; readonly message: string; readonly reason?: string };

type DispatchLine = TraceLine & { readonly records: number; readonly eventsDropped: number };

type Played = {
  readonly code: number;
  readonly logs: readonly string[];
  readonly errors: readonly Report[];
  readonly trace: readonly TraceLine[];
  readonly dispatches: readonly DispatchLine[];
  readonly tree: string;
  readonly stderr: string;
};

const bundled = new Map<string, string>();

async function bundle(fixture: string, directory = FIXTURES): Promise<string> {
  const source = join(directory, fixture);
  const known = bundled.get(source);

  if (known !== undefined) return known;
  const out = join(ROOT, `${fixture.replace(/\.tsx$/u, "")}.js`);

  await bundleApp(source, out);
  bundled.set(source, out);

  return out;
}

type Step = { readonly step: string; readonly action?: string; readonly key?: string; readonly burst?: number; readonly x?: number; readonly y?: number };

function tap(key: string, burst?: number): Step {
  const step: Step = { step: "pointer", action: "tap", key };

  return burst === undefined ? step : { ...step, burst };
}

function lines(text: string): string[] {
  return text.split(/\r?\n/u).filter((line) => line !== "");
}

/** The console lines of a run's stderr. */
function consoleOf(stderr: string): string[] {
  // SAFETY: the host prints a console line as {"type":"console","level":..,"text":..} (engine/js-host session.cc).
  return lines(stderr).flatMap((line) => (line.startsWith('{"type":"console"') ? [(JSON.parse(line) as { text: string }).text] : []));
}

/** Runs a bundle under scx-app with a script of steps; collects its console lines, reports, trace and final tree. */
async function play(name: string, bundlePath: string, steps: readonly Step[], environment: Readonly<Record<string, string>> = {}, size = "320x240"): Promise<Played> {
  const script = join(ROOT, `${name}.script.json`);
  const tracePath = join(ROOT, `${name}.trace.jsonl`);
  const treePath = join(ROOT, `${name}.tree.json`);

  writeFileSync(script, JSON.stringify([...steps, { step: "tree", path: treePath }], null, 2));
  const run = await runExecutable("scx-app", ["--bundle", bundlePath, "--size", size, "--script", script, "--trace", tracePath], { ...PRIMARY.environment, ...environment }, 120_000);

  writeFileSync(join(ROOT, `${name}.stderr.txt`), run.stderr);
  const trace = readTrace(tracePath);

  return {
    code: run.code,
    logs: consoleOf(run.stderr),
    // SAFETY: the host prints a report as {"type":"error","kind","stage","message","stack"[,"reason"]}.
    errors: lines(run.stderr).filter((line) => line.startsWith('{"type":"error"')).map((line) => JSON.parse(line) as Report),
    trace,
    dispatches: trace.filter((line): line is DispatchLine => line.type === "dispatch"),
    tree: (() => {
      try {
        return readFileSync(treePath, "utf8");
      } catch {
        return "";
      }
    })(),
    stderr: run.stderr,
  };
}

const fixture = async (name: string, fixtureFile: string, steps: readonly Step[], environment: Readonly<Record<string, string>> = {}) => play(name, await bundle(fixtureFile), steps, environment);

describe("events reach JS", () => {
  test("[stale-node] a record for a node the handler removed is dropped, the node that replaced it gets nothing, and a new one works", async () => {
    const played = await fixture("stale-node", "swap.tsx", [tap("a", 2), tap("c"), tap("a")]);

    expect(played.code).toBe(0);
    expect(played.errors).toEqual([]);
    // a runs once; its second record finds a removed node; c is not given a's record; c and then the new a run once each.
    expect(played.logs).toEqual(["a", "c", "a"]);
    expect(played.dispatches.map((line) => [line.records, line.eventsDropped])).toEqual([[2, 1], [1, 0], [1, 0]]);
  }, TIMEOUT_MS);

  test("[handler-destroys] a handler that destroys its own node, with a second record waiting, drops it without a throw", async () => {
    const played = await fixture("handler-destroys", "destroy.tsx", [tap("a", 2)]);

    expect(played.code).toBe(0);
    expect(played.errors).toEqual([]);
    expect(played.logs).toEqual(["a"]);
    expect(played.dispatches.map((line) => [line.records, line.eventsDropped])).toEqual([[2, 1]]);
    // SAFETY: the script's tree step writes tree::dump_json, which is a Dump.
    const tree = JSON.parse(played.tree) as Dump;

    expect(find(tree, "a")).toBeUndefined();
    expect(find(tree, "page")).toBeDefined();
  }, TIMEOUT_MS);

  test("[buffer-full] records past the buffer's capacity are counted, the ones that fit run, and the next tap works", async () => {
    const played = await fixture("buffer-full", "buffer.tsx", [tap("counter", 1100), tap("report"), tap("counter"), tap("report")]);

    expect(played.code).toBe(0);
    expect(played.logs).toEqual(["presses=1024", "presses=1025"]);
    expect(played.dispatches[0]).toMatchObject({ records: 1024, dropped: 76, eventsDropped: 0 });
    expect(played.errors).toEqual([]);
  }, TIMEOUT_MS);

  test("[corrupt-cursors] a header JS broke is reported once, the buffer is reset, and the next tap works", async () => {
    const played = await fixture("corrupt-cursors", "corrupt.tsx", [tap("a"), tap("a")]);

    expect(played.logs).toEqual(["a1", "a2"]);
    expect(played.errors).toHaveLength(1);
    expect(played.errors[0]).toMatchObject({ stage: "events" });
    expect(played.errors[0]?.message).toContain("cursors are out of range");
    expect(played.code).toBe(1);
    expect(played.dispatches.map((line) => line.records)).toEqual([1, 1]);
  }, TIMEOUT_MS);

  test("[handler-throws] a handler that throws is reported once and the other records of the dispatch still run", async () => {
    const played = await fixture("handler-throws", "throws.tsx", [tap("a", 3)]);

    expect(played.logs).toEqual(["h1", "h2", "h3"]);
    expect(played.errors).toHaveLength(1);
    expect(played.errors[0]).toMatchObject({ kind: "js_error", stage: "dispatch" });
    expect(played.errors[0]?.message).toContain("handler failed on purpose");
    expect(played.code).toBe(1);
  }, TIMEOUT_MS);

  test("[listen-drift] a handler set, replaced and removed leaves the LISTEN mask and the table in agreement", async () => {
    const played = await fixture("listen-drift", "drift.tsx", [tap("b"), tap("a"), tap("b"), tap("a"), tap("b")]);

    expect(played.code).toBe(0);
    expect(played.errors).toEqual([]);
    expect(played.logs).toEqual(["armed=true handlers=2", "b", "armed=false handlers=1"]);

    // The records each tap made: the node with no handler makes none, so the mask follows the table.
    const made = played.trace.flatMap((line) => (line.type === "input" && line.kind === "pointer_up" ? [line.records ?? 0] : []));

    expect(made).toEqual([0, 1, 1, 1, 0]);
  }, TIMEOUT_MS);
});

/** A Solid twin of a paint-lab scene, made from the scene's own tree dump: every keyed node logs its key when pressed. */
function twinSource(root: Dump): string {
  const camel = (name: string) => name.replace(/_([a-z])/gu, (_match, letter: string) => letter.toUpperCase());

  const emit = (node: Dump, indent: string): string => {
    if (node.type === "text_node") return `${indent}{${JSON.stringify(node.text ?? "")}}`;
    const tag = node.type === "text" ? "text" : "view";
    const props = Object.entries(node.props ?? {}).map(([name, value]) => [camel(name), JSON.stringify(value)] as const);
    const ofElement = (name: string) => PROPS.some((info) => info.name === name && info.element === true);
    const style = props.filter(([name]) => !ofElement(name)).map(([name, value]) => `${name}: ${value}`);
    const own = props.filter(([name]) => ofElement(name)).map(([name, value]) => ` ${name}={${value}}`).join("");
    const key = node.key === null || node.key === undefined ? "" : ` key=${JSON.stringify(node.key)} onPress={() => console.log(${JSON.stringify(`hit:${node.key}`)})}`;
    const children = (node.children ?? []).map((child) => emit(child, `${indent}  `));
    const open = `${indent}<${tag}${key}${own} style={{ ${style.join(", ")} }}`;

    return children.length === 0 ? `${open} />` : `${open}>\n${children.join("\n")}\n${indent}</${tag}>`;
  };

  const page = (root.children ?? []).map((child) => emit(child, "    "));

  return `import { render } from "@scx/solid";\n\nrender(() => (\n  <>\n${page.join("\n")}\n  </>\n));\n`;
}

describe("hit table through Solid", () => {
  const scenes = [...new Set(HITS.map((hit) => hit.scene))];

  for (const scene of scenes) {
    test(`[hit-table-solid] ${scene}: the handler that runs is the one of the key the table names`, async () => {
      const directory = join(ROOT, "hit-table");

      mkdirSync(directory, { recursive: true });
      const treePath = join(directory, `${scene}.native.tree.json`);
      const native = await runExecutable("scx-paint-lab", ["--scene", scene, "--tree", treePath], PRIMARY.environment);

      expect(native.code, native.stderr).toBe(0);
      writeFileSync(join(directory, `${scene}.tsx`), twinSource(readDump(treePath)));
      const rows = HITS.filter((hit) => hit.scene === scene);
      const played = await play(`hit-table-${scene}`, await bundle(`${scene}.tsx`, directory), rows.map((row) => ({ step: "pointer", action: "tap", x: row.x, y: row.y })));

      expect(played.errors).toEqual([]);
      expect(played.code).toBe(0);

      // One group of trace lines per tap: the events it caused are the handlers that ran.
      const groups: string[][] = [];

      for (const line of played.trace) {
        if (line.type === "input" && line.kind === "pointer_down") groups.push([]);

        if (line.type === "event") groups.at(-1)?.push(line.key ?? "null");
      }

      expect(groups).toHaveLength(rows.length);
      const wrong = rows.filter((row, index) => JSON.stringify(groups[index]) !== JSON.stringify(row.key === null ? [] : [row.key])).map((row) => `${row.scene} (${row.x},${row.y}) wanted ${row.key} got ${JSON.stringify(played.trace.length === 0 ? [] : groups[rows.indexOf(row)])}: ${row.why}`);

      expect(wrong).toEqual([]);
      expect(played.logs).toEqual(rows.flatMap((row) => (row.key === null ? [] : [`hit:${row.key}`])));
    }, TIMEOUT_MS);
  }
});

describe.skipIf(process.platform !== "win32")("a real click", () => {
  const WM_LBUTTONDOWN = 0x0201;
  const WM_LBUTTONUP = 0x0202;

  const windows = process.platform === "win32" ? dlopen("user32.dll", {
    FindWindowW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.u64 },
    PostMessageW: { args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i32 },
    SetThreadDpiAwarenessContext: { args: [FFIType.i64], returns: FFIType.i64 },
  }) : undefined;

  async function until<T>(what: string, read: () => T | undefined, limitMs = 20_000): Promise<T> {
    const start = performance.now();

    while (performance.now() - start < limitMs) {
      const value = read();

      if (value !== undefined) return value;
      await Bun.sleep(50);
    }

    throw new Error(`timed out waiting for ${what}`);
  }

  function post(window: bigint, message: number, x: number, y: number): void {
    expect(windows?.symbols.PostMessageW(window, message, message === WM_LBUTTONDOWN ? 1n : 0n, BigInt(Math.round(x) | (Math.round(y) << 16)))).toBe(1);
  }

  /** The trace lines of the input path, without their times: what a tap did, in order. */
  function inputPath(trace: readonly TraceLine[]): string[] {
    return trace.flatMap((line) => {
      if (!["input", "event", "dispatch"].includes(line.type)) return [];
      const { t: _t, x: _x, y: _y, scale: _scale, ...rest } = line;

      return [JSON.stringify(rest)];
    });
  }

  /** The centre of a keyed node's rect. */
  function centreOf(tree: Dump, key: string) {
    const rect = find(tree, key)?.rect;

    if (rect === undefined) throw new Error(`no node has the key "${key}"`);

    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }

  /** Posts a press and release at the point (window points times the scale = pixels) and waits for the frame that draws the change. */
  async function clickAndWait(window: bigint, tracePath: string, point: { readonly x: number; readonly y: number }): Promise<void> {
    const first = await until("the first frame", () => readTrace(tracePath).find((line) => line.type === "frame"));
    const scale = first.scale ?? 1;

    post(window, WM_LBUTTONDOWN, point.x * scale, point.y * scale);
    post(window, WM_LBUTTONUP, point.x * scale, point.y * scale);
    await until("the dispatch", () => readTrace(tracePath).find((line) => line.type === "dispatch"));
    await until("the frame that draws the change", () => {
      const trace = readTrace(tracePath);
      const dispatched = trace.findIndex((line) => line.type === "dispatch");

      return trace.some((line, index) => index > dispatched && line.type === "frame" && line.drawn === true) ? true : undefined;
    });
  }

  test("[real-click] a posted press flips a Solid app's state through onPress and takes the scripted tap's path", async () => {
    const directory = join(ROOT, "real-click");

    mkdirSync(directory, { recursive: true });
    const bundlePath = await bundle("click.tsx");
    const scripted = await play("real-click-scripted", bundlePath, [tap("pad")], {}, "800x600");

    expect(scripted.logs).toEqual(["state=on"]);
    // SAFETY: the script's tree step writes tree::dump_json, which is a Dump.
    const centre = centreOf(JSON.parse(scripted.tree) as Dump, "pad");

    const tracePath = join(directory, "window.trace.jsonl");
    const child = Bun.spawn([binary("scx-app"), "--bundle", bundlePath, "--trace", tracePath, "--exit-after-ms", "60000"], { stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_DAMAGE_CHECK: "1" } });

    try {
      // A DPI-unaware sender has the pixel coordinates of a posted mouse message scaled by the system; per-monitor aware (-4) posts them as given.
      windows?.symbols.SetThreadDpiAwarenessContext(-4n);
      const title = Buffer.from("scx\0", "utf16le");

      const window = await until("the window", () => {
        const found = windows?.symbols.FindWindowW(null, ptr(title)) ?? 0n;

        return found === 0n ? undefined : found;
      });

      await clickAndWait(window, tracePath, centre);
    } finally {
      child.kill();
    }

    const [stderr] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    const trace = readTrace(tracePath);

    writeFileSync(join(directory, "window.stderr.txt"), stderr);
    // The real click changed the state through onPress: the handler logged it, with no scxApp call anywhere in the fixture.
    expect(consoleOf(stderr)).toEqual(["state=on"]);
    expect(inputPath(trace)).toEqual(inputPath(scripted.trace));
    expect(trace.filter((line) => line.type === "frame" && line.drawn === true).length).toBeGreaterThanOrEqual(2);
  }, TIMEOUT_MS);
});

/** What reads.tsx prints from its handlers. */
type ReadsResult = { readonly wrong?: number; readonly calls?: number; readonly results?: Readonly<Record<string, string>>; readonly before?: unknown; readonly after?: unknown };

function resultOf(played: Played, index: number): ReadsResult {
  expect(played.errors).toEqual([]);
  expect(played.code).toBe(0);
  const text = played.logs[index];

  expect(text).toBeDefined();

  // SAFETY: reads.tsx prints one JSON object per handler.
  return JSON.parse(text ?? "{}") as ReadsResult;
}

describe("reads", () => {
  test("[read-after-write] measure and hitTest right after a write see it", async () => {
    const played = await fixture("read-after-write", "reads.tsx", [tap("raw")]);

    expect(resultOf(played, 0)).toEqual({ before: { rect: 50, hit: false }, after: { rect: 120, hit: true } });
  }, TIMEOUT_MS);

  test("[reads-pending] 100,000 writes each followed by reads answer from the write just made", async () => {
    const played = await fixture("reads-pending", "reads.tsx", [tap("loop")]);
    const result = resultOf(played, 0);

    expect(result.wrong).toBe(0);
    expect(result.calls).toBe(300_000);
  }, TIMEOUT_MS);

  test("[reads-signature] arguments a read does not take throw a TypeError, numbers that name nothing answer 0", async () => {
    const played = await fixture("reads-signature", "reads.tsx", [tap("sig")]);
    const result = resultOf(played, 0);

    expect(result.results).toEqual({
      "measure:valid": "1",
      "measure:string": "TypeError",
      "measure:object": "TypeError",
      "measure:undefined": "TypeError",
      "measure:fraction": "0",
      "measure:negative": "0",
      "measure:nan": "0",
      "measure:huge": "0",
      "measure:zero": "0",
      "hit:inside": "true",
      "hit:string": "TypeError",
      "hit:second-string": "TypeError",
      "hit:one-argument": "TypeError",
      "hit:nan": "0",
      "hit:infinity": "0",
      "hit:negative": "0",
    });
  }, TIMEOUT_MS);
});

describe("refusals", () => {
  test("[prop-checks] a value the decoder would refuse throws at the call that sets it, naming the prop", async () => {
    const keys = ["negative", "above-max", "string", "nan", "color", "enum", "key", "fine"];
    const played = await fixture("prop-checks", "badprops.tsx", keys.map((key) => tap(key)));

    // Nothing was refused by the engine: no report, a clean exit, and the one good change was applied.
    expect(played.errors).toEqual([]);
    expect(played.code).toBe(0);
    expect(played.logs).toEqual([
      "negative: RangeError width must be at least 0, got -5",
      "above-max: RangeError opacity must be at most 1, got 2",
      'string: TypeError width expects a number, got "60"',
      "nan: RangeError width must be a finite number, got NaN",
      "color: TypeError fill expects \"#rrggbb\", \"#rrggbbaa\" or a number, got 12.5",
      "enum: TypeError flexDirection expects one of column, row, column_reverse, row_reverse, got sideways",
      "key: TypeError key expects a string, got 7",
      "fine: accepted",
    ]);
    // SAFETY: the script's tree step writes tree::dump_json, which is a Dump.
    expect(find(JSON.parse(played.tree) as Dump, "box")?.rect?.width).toBe(60);
  }, TIMEOUT_MS);

  test("[rejected-batch] after the engine refuses a batch the app is broken: reported once, the last good tree stays, nothing is resynced", async () => {
    const played = await fixture("rejected-batch", "broken.tsx", [tap("touch"), tap("bad"), tap("touch"), tap("bad"), tap("touch")]);
    // SAFETY: the script's tree step writes tree::dump_json, which is a Dump.
    const label = (tree: string) => find(JSON.parse(tree) as Dump, "label")?.children?.[0]?.text;

    expect(played.errors).toHaveLength(1);
    expect(played.errors[0]).toMatchObject({ kind: "rejected", stage: "apply", reason: "invalid_id" });
    expect(played.code).toBe(1);
    // The first touch was applied before the refusal; the two after it were not, and the second refusal was not reported.
    expect(label(played.tree)).toBe("after");
  }, TIMEOUT_MS);
});
