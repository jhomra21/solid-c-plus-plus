/**
 * End-to-end test of @scx/solid's op writer and shadow tree against the real engine decoder. The
 * failure lists are in packages/solid/src/op-writer.ts and shadow-tree.ts; each bracketed name below
 * is one entry. The cases (tools/e2e/fixtures/solid-writer/cases.ts) are bundled with the package's
 * own bundler and evaluated by scx-js-run, which applies what the writer wrote through the same
 * Document::apply the engine uses. Every case runs on each backend the machine has (V8, and
 * JavaScriptCore on macOS). Outputs are kept in artifacts/e2e/solid-writer/<backend>/.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { bundleApp } from "../../packages/solid/bundle.ts";

import { BACKENDS, runJs, stepOf, stepsOf, summaryOf } from "./js.ts";

import type { Backend, JsRun } from "./js.ts";

const ARTIFACT_ROOT = join("artifacts", "e2e", "solid-writer");
const BUNDLE = join(ARTIFACT_ROOT, "cases.js");
const TIMEOUT_MS = 120_000;

type Dump = {
  readonly id: number;
  readonly type: string;
  readonly key?: string | null;
  readonly text?: string;
  readonly rect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly props?: Record<string, number | string>;
  readonly children?: readonly Dump[];
};

beforeAll(async () => {
  await bundleApp(join("tools", "e2e", "fixtures", "solid-writer", "cases.ts"), BUNDLE);
});

/** Runs the bundle, then each step: calls of `cases` names, each followed by --apply. */
async function runCases(backend: Backend, name: string, cases: readonly string[], extra: readonly string[] = []): Promise<JsRun> {
  const steps = cases.flatMap((entry) => (entry.startsWith("--") ? [entry] : ["--call", entry, "--apply"]));

  return runJs(join(ARTIFACT_ROOT, backend.name), name, ["--eval", BUNDLE, ...extra, ...steps], backend, 90_000);
}

type CaseResult = Record<string, number | string | boolean>;

function resultOf(run: JsRun, index = 0): CaseResult {
  const call = stepsOf(run, "call")[index];

  if (call?.ok !== true || call.value === undefined) throw new Error(`call ${index} failed: ${run.stdout}`);

  // SAFETY: every case returns JSON.stringify of a plain object (tools/e2e/fixtures/solid-writer/cases.ts).
  return JSON.parse(call.value) as CaseResult;
}

function applies(run: JsRun): readonly (typeof run.lines)[number][] {
  return stepsOf(run, "apply");
}

function loadTree(backend: Backend, name: string): Dump {
  // SAFETY: scx-js-run --tree writes tree::dump_json.
  return JSON.parse(readFileSync(join(ARTIFACT_ROOT, backend.name, `${name}.tree.json`), "utf8")) as Dump;
}

function flatten(node: Dump): Dump[] {
  return [node, ...(node.children ?? []).flatMap(flatten)];
}

describe.each(BACKENDS.map((backend) => [backend.name, backend] as const))("solid-writer on %s", (_name, backend) => {
  describe("op writer: failure list of packages/solid/src/op-writer.ts", () => {
    test("[word-count] ops of every length decode, and the tree is what was written", async () => {
      const run = await runCases(backend, "word-count", ["wordCount"], ["--tree", join(ARTIFACT_ROOT, backend.name, "word-count.tree.json")]);

      expect(resultOf(run)).toEqual({ ok: true, seq: 1 });
      expect(applies(run)[0]).toMatchObject({ ok: true, status: "applied", nodes: 4, frameSeq: 1 });
      const nodes = flatten(loadTree(backend, "word-count"));
      const view = nodes.find((node) => node.key === "counted-view");

      expect(view?.rect?.width).toBe(120);
      expect(view?.rect?.height).toBe(40);
      expect(view?.props?.["fill"]).toBe("#ff0000ff");
      expect(nodes.find((node) => node.type === "text_node")?.text).toBe("counted");
    }, TIMEOUT_MS);

    test("[float-bits] numbers arrive as the same floats", async () => {
      const run = await runCases(backend, "float-bits", ["floatBits"], ["--tree", join(ARTIFACT_ROOT, backend.name, "float-bits.tree.json")]);

      expect(resultOf(run)).toEqual({ one: 0x3f800000, minusTwo: 0xc0000000, half: 0x3f000000, ok: true });
      const view = flatten(loadTree(backend, "float-bits")).find((node) => node.id !== 1);

      expect(view?.rect?.width).toBe(12.5);
      expect(view?.rect?.height).toBe(100.25);
    }, TIMEOUT_MS);

    test("[utf8-strings] two-, three- and four-byte characters arrive intact and a lone surrogate becomes U+FFFD", async () => {
      const run = await runCases(backend, "utf8-strings", ["utf8Strings"], ["--tree", join(ARTIFACT_ROOT, backend.name, "utf8-strings.tree.json")]);
      const texts = flatten(loadTree(backend, "utf8-strings")).filter((node) => node.type === "text_node").map((node) => node.text);

      expect(applies(run)[0]).toMatchObject({ ok: true, status: "applied" });
      expect(texts).toEqual([
        "héllo wörld",
        "日本語",
        "😀 emoji",
        "lone \ufffd surrogate",
        "",
        "\u007f\u0080\u07ff\u0800\uffff",
        "\u{10000}\u{10ffff}",
        "\ufffd low first \ufffd\u{10000} high last \ufffd",
        "nul\u0000kept",
        "after",
      ]);
    }, TIMEOUT_MS);

    test("[chunk-flush] 100000 ops across several flushed chunks all arrive, with one batch", async () => {
      const run = await runCases(backend, "chunk-flush", ["chunkFlush"]);
      const result = resultOf(run);

      expect(result["ok"]).toBe(true);
      expect(Number(result["flushes"])).toBeGreaterThanOrEqual(2);
      expect(applies(run)[0]).toMatchObject({ ok: true, status: "applied", nodes: 100_001, frameSeq: 1 });
    }, TIMEOUT_MS);

    test("[stale-views] a write after the engine replaced the buffers goes to the new ones", async () => {
      const run = await runCases(backend, "stale-views", ["staleStart", "--swap-buffers", "staleFinish"]);
      const calls = stepsOf(run, "call");

      expect(stepOf(run, "swap-buffers").ok).toBe(true);
      expect(calls.every((call) => call.ok === true)).toBe(true);
      expect(resultOf(run, 1)).toMatchObject({ ok: true, bufferBytes: 524_288 });
      expect(applies(run).at(-1)).toMatchObject({ ok: true, status: "applied", frameSeq: 1 });
    }, TIMEOUT_MS);

    test("[rejected-batch] a batch the decoder refuses is reported with its reason and leaves the tree alone", async () => {
      const run = await runCases(backend, "rejected-batch", ["rejectedBatch"]);

      expect(resultOf(run)["ok"]).toBe(true);
      expect(applies(run)[0]).toMatchObject({ ok: false, status: "rejected", reason: "invalid_id", nodes: 1, frameSeq: 0 });
    }, TIMEOUT_MS);

    test("[id-reuse] a released slot comes back one generation up, and the old id is refused as stale", async () => {
      const run = await runCases(backend, "id-reuse", ["idReuseCreate", "idReuseDestroy", "idReuseAgain", "idStale"]);

      expect(resultOf(run, 0)).toMatchObject({ index: 2, generation: 0 });
      expect(resultOf(run, 2)).toMatchObject({ index: 2, generation: 1 });
      expect(applies(run).map((entry) => entry.status)).toEqual(["applied", "applied", "applied", "rejected"]);
      expect(applies(run)[3]?.reason).toBe("stale_id");
      expect(applies(run)[2]?.nodes).toBe(2);
    }, TIMEOUT_MS);

    test("[id-reuse] running out of ids sets a sticky error and never returns id 0 as a node", async () => {
      const run = await runCases(backend, "out-of-ids", ["outOfIds"]);

      expect(resultOf(run)).toEqual({ count: 16_777_214, last: 0, error: "out_of_ids", ok: false });
    }, TIMEOUT_MS);

    test("[frame-seq] frame numbers rise by one per commit, and a replayed number is refused", async () => {
      const run = await runCases(backend, "frame-seq", ["frameBatch", "frameSecond", "frameReplay"]);

      expect(resultOf(run, 0)).toEqual({ seq: 1 });
      expect(resultOf(run, 1)).toEqual({ seq: 2, headerFrame: 2 });
      expect(applies(run).map((entry) => entry.status)).toEqual(["applied", "applied", "rejected"]);
      expect(applies(run)[2]?.reason).toBe("frame_seq_backwards");
    }, TIMEOUT_MS);

    test("[overflow] an op that cannot fit sets the error, flushes nothing, and the next batch is clean", async () => {
      const run = await runCases(backend, "overflow", ["overflow"]);

      expect(resultOf(run)).toEqual({ failed: "overflow", seq: 0, recovered: 1, ok: true });
      // Only the recovered batch is in the tree: the root and its one view.
      expect(applies(run)[0]).toMatchObject({ ok: true, status: "applied", nodes: 2, frameSeq: 1 });
    }, TIMEOUT_MS);

    test("[prop-kind] the wrong op for a prop is refused by the decoder, and props.ts picks the right one", async () => {
      const wrong = await runCases(backend, "prop-kind-wrong", ["propKindWrong"]);
      const right = await runCases(backend, "prop-kind-right", ["propKindRight"]);

      expect(applies(wrong)[0]).toMatchObject({ ok: false, status: "rejected", reason: "prop_type_mismatch" });
      expect(applies(right)[0]).toMatchObject({ ok: true, status: "applied" });
      const result = resultOf(right);

      expect(String(result["unknown"])).toContain("is not an scx prop");
      expect(String(result["badColor"])).toContain("fill expects");
    }, TIMEOUT_MS);
  });

  describe("shadow tree: failure list of packages/solid/src/shadow-tree.ts", () => {
    test("[cycle] inserting a node into itself or its own descendant throws before any op is written", async () => {
      const run = await runCases(backend, "cycle", ["cycle"]);
      const result = resultOf(run);

      expect(result["message"]).toBe("insertNode: the parent is inside the node");
      expect(result["self"]).toBe("insertNode: the parent is inside the node");
      expect(applies(run)[0]).toMatchObject({ ok: true, status: "applied", nodes: 4 });
      expect(summaryOf(run).listenerErrors).toBe(0);
    }, TIMEOUT_MS);

    test("[anchor] an anchor that is not a child of the parent throws, and nothing is written for it", async () => {
      const run = await runCases(backend, "anchor", ["anchor"]);

      expect(resultOf(run)["message"]).toBe("insertNode: the anchor is not a child of the parent");
      // root, app, the other view, the stranger and the child: all created, the refused insert not written.
      expect(applies(run)[0]).toMatchObject({ ok: true, status: "applied", nodes: 5 });
    }, TIMEOUT_MS);

    test("[dead-node] a removed node is destroyed at the commit and cannot be inserted again", async () => {
      const run = await runCases(backend, "dead-node", ["deadStart", "deadReinsert"]);

      expect(resultOf(run, 1)).toEqual({ message: "insertNode: the node was removed and its ids are gone", alive: false });
      expect(applies(run).map((entry) => entry.nodes)).toEqual([2, 2]);
    }, TIMEOUT_MS);

    test("[virtual-marker] a marker is never sent to the engine, and an insert before it lands before the next real node", async () => {
      const run = await runCases(backend, "virtual-marker", ["virtualMarker"], ["--tree", join(ARTIFACT_ROOT, backend.name, "virtual-marker.tree.json")]);

      expect(resultOf(run)).toEqual({ markerId: 0 });
      // root, app, first, last, the text element and its text node: no seventh node for the marker.
      expect(applies(run)[0]).toMatchObject({ ok: true, status: "applied", nodes: 6 });
      const app = flatten(loadTree(backend, "virtual-marker")).find((node) => node.id !== 1 && (node.children ?? []).length === 3);

      expect((app?.children ?? []).map((child) => child.type)).toEqual(["view", "text", "view"]);
    }, TIMEOUT_MS);
  });
});
