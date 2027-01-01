/**
 * The Phase 3 M0 failure list (the header of tools/e2e/schema.test.ts), the cases that need the engine: the real executables,
 * with apps bundled by @scx/solid's own bundler and raw op buffers.
 *
 * Artifacts: artifacts/e2e/text-input/ (bundles, pictures, tree dumps, replay files).
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { brotliDecompressSync } from "node:zlib";

import { bundleApp } from "../../packages/solid/bundle.ts";
import { ElementType, PROPS } from "../../schema/generated/schema.ts";

import { find, flatten, loadPng, PRIMARY, readDump, readText, runExecutable, withoutIds } from "./examples.ts";
import { CASES, goldenPath, PAINT_CASES, snapArguments } from "./golden-cases.ts";
import { compareWithCap, expectIdentical, expectWithinCap, runForGolden } from "./golden.ts";
import { binary, runJs, stepsOf } from "./js.ts";
import { nodeId, OpBatch } from "./ops.ts";
import { IGNORED_PROPS } from "./phase3-ignored.ts";

import type { Dump } from "./examples.ts";
import type { GoldenCase } from "./golden-cases.ts";

const DIRECTORY = join("artifacts", "e2e", "text-input");
const FIXTURES = join("tools", "e2e", "fixtures");
const TIMEOUT_MS = 180_000;

mkdirSync(DIRECTORY, { recursive: true });

const snake = (name: string): string => name.replaceAll(/[A-Z]/gu, (letter) => "_" + letter.toLowerCase());

/** Writes an entry file and bundles it. */
async function bundleSource(name: string, source: string): Promise<string> {
  const entry = join(DIRECTORY, `${name}.ts`);
  const out = join(DIRECTORY, `${name}.js`);

  writeFileSync(entry, source);
  await bundleApp(entry, out);

  return out;
}

const modulePath = (path: string): string => JSON.stringify(resolve(path).replaceAll("\\", "/"));

describe("old bundles", () => {
  test("[old-bundle-still-runs] the c6b33e3 hello bundle gives the C++ scene's tree and the golden pictures", async () => {
    const bundle = join(DIRECTORY, "hello-c6b33e3.js");

    writeFileSync(bundle, brotliDecompressSync(readFileSync(join(FIXTURES, "old-bundle", "hello-c6b33e3.js.br"))));

    for (const entry of CASES.filter((candidate) => candidate.executable === "scx-hello")) {
      const stem = join(DIRECTORY, `old-${entry.scene ?? "scene"}-x${entry.scale}`);
      const args = [...snapArguments(entry, `${stem}.png`), "--tree", `${stem}.tree.json`, "--bundle", bundle];
      const old = await runForGolden("scx-hello-solid", args, `${stem}.png`, PRIMARY.environment);

      expect(old.run.stderr).not.toContain("js_error");
      const twin = await runExecutable("scx-hello", [...snapArguments(entry, `${stem}-cpp.png`), "--tree", `${stem}-cpp.tree.json`], PRIMARY.environment);

      expect(twin.code, twin.stderr).toBe(0);
      expect(withoutIds(readText(`${stem}.tree.json`))).toBe(withoutIds(readText(`${stem}-cpp.tree.json`)));
      expectWithinCap(compareWithCap(loadPng(old.picture), loadPng(goldenPath(entry)), old.adapter, stem), stem);
    }
  }, TIMEOUT_MS);
});

type Rebuilt = { readonly png: string; readonly tree: Dump; readonly golden: () => void };

async function rebuilt(name: string, source: Dump, size: string, entry: GoldenCase, ignored: boolean): Promise<Rebuilt> {
  const stem = `${name}-${ignored ? "ignored" : "plain"}`;
  const call = `import { rebuild } from ${modulePath(join(FIXTURES, "text-input", "rebuild.ts"))};\nrebuild(${JSON.stringify(source)}, ${ignored});\n`;
  const bundle = await bundleSource(stem, call);
  const png = join(DIRECTORY, `${stem}.png`);
  const tree = join(DIRECTORY, `${stem}.tree.json`);
  const args = ["--bundle", bundle, "--size", size, "--scale", String(entry.scale), "--snap", png, "--tree", tree];
  const drawn = await runForGolden("scx-app", args, png, PRIMARY.environment);

  expect(drawn.run.stderr).not.toContain("js_error");

  return {
    png,
    tree: readDump(tree),
    golden: () => expectWithinCap(compareWithCap(loadPng(png), loadPng(goldenPath(entry)), drawn.adapter, stem), stem),
  };
}

describe("ignored props", () => {
  for (const entry of [...CASES, ...PAINT_CASES]) {
    const name = `${entry.directory}-${(entry.scene ?? "scene").replaceAll("@", "-at-")}-x${entry.scale}`;

    test(`[ignored-props-paint-nothing] ${name} with every ignored prop written is byte for byte the same picture`, async () => {
      const png = join(DIRECTORY, `${name}-cpp.png`);
      const dump = join(DIRECTORY, `${name}-cpp.tree.json`);
      const cpp = await runExecutable(entry.executable, [...snapArguments(entry, png), "--tree", dump], PRIMARY.environment);

      expect(cpp.code, cpp.stderr).toBe(0);
      const image = loadPng(png);
      const size = `${image.width / entry.scale}x${image.height / entry.scale}`;
      const source = readDump(dump);
      const plain = await rebuilt(name, source, size, entry, false);
      const written = await rebuilt(name, source, size, entry, true);

      // The rebuilt scene must be the C++ one, or the next comparison says nothing about it.
      expectIdentical(plain.png, png, `${name}: the scene rebuilt from its dump`);
      expectIdentical(written.png, plain.png, `${name}: with the ignored props`);
      written.golden();

      for (const node of flatten(written.tree).filter((candidate) => candidate.type !== "text_node" && candidate !== written.tree)) {
        const expected = IGNORED_PROPS.filter(([prop]) => PROPS.find((info) => info.name === prop)?.on?.includes(node.type) !== false);

        expect(Object.keys(node.props ?? {})).toEqual(expect.arrayContaining(expected.map(([prop]) => snake(prop))));
      }

      expect(flatten(written.tree).some((node) => node.type === "text_input")).toBe(true);
    }, TIMEOUT_MS);
  }
});

type Paint = { readonly emitted: number; readonly glyphs: number };

const BOX_STYLE = { fill: "#3b82f6ff", radius: 6, borderWidth: 2, borderColor: "#ff0000ff" };

/** A column of three boxes of `type`: sized by a style, sized by a style with padding, and sized by padding alone. */
async function boxes(type: "view" | "text_input"): Promise<{ png: string; tree: Dump; paint: Paint }> {
  const variants = [
    { key: "sized", style: { ...BOX_STYLE, width: 100, height: 30 } },
    { key: "padded", style: { ...BOX_STYLE, width: 100, height: 30, padding: 20 } },
    { key: "unsized", style: { ...BOX_STYLE, paddingLeft: 12, paddingTop: 8, paddingRight: 4, paddingBottom: 2 } },
  ];

  const extra = type === "text_input" ? { value: "typed", placeholder: "hint" } : {};

  const source = [
    `import { createElement, insertNode, render, setProp } from ${modulePath(join("packages", "solid", "src", "renderer.ts"))};`,
    "render(() => {",
    '  const page = createElement("view", { style: { width: 200, height: 160, alignItems: "flex_start", gap: 8, padding: 8, fill: "#121314ff" } });',
    `  for (const { key, style } of ${JSON.stringify(variants)}) {`,
    `    const box = createElement(${JSON.stringify(type)}, { ...${JSON.stringify(extra)}, key, style });`,
    "    insertNode(page, box);",
    "  }",
    "  return page;",
    "});",
    "",
  ].join("\n");

  const bundle = await bundleSource(`inert-${type}`, source);
  const png = join(DIRECTORY, `inert-${type}.png`);
  const tree = join(DIRECTORY, `inert-${type}.tree.json`);
  const run = await runExecutable("scx-app", ["--bundle", bundle, "--size", "200x160", "--snap", png, "--tree", tree], PRIMARY.environment);

  expect(run.code, run.stderr).toBe(0);
  expect(run.stderr).not.toContain("js_error");
  const line = run.stdout.split(/\r?\n/u).find((candidate) => candidate.startsWith('{"type":"paint"'));

  if (line === undefined) throw new Error("no paint line: " + run.stdout);

  // SAFETY: a JS host prints one {"type":"paint",...} line per snapshot (engine/scx/src/headless_run.cc, print_paint).
  return { png, tree: readDump(tree), paint: JSON.parse(line) as Paint };
}

describe("text_input", () => {
  test("[text-input-inert] it lays out and paints as an empty view, with no glyphs", async () => {
    const view = await boxes("view");
    const input = await boxes("text_input");

    for (const key of ["sized", "padded", "unsized"]) {
      expect(find(input.tree, key)?.type).toBe("text_input");
      expect(find(input.tree, key)?.rect, key).toEqual(find(view.tree, key)?.rect);
    }

    expect(find(input.tree, "unsized")?.rect).toMatchObject({ width: 16, height: 10 });
    expect(input.paint.glyphs).toBe(0);
    expect(input.paint.emitted).toBe(view.paint.emitted);
    expectIdentical(input.png, view.png, "text_input against an empty view");
  }, TIMEOUT_MS);
});

type Outcome = { readonly status: string; readonly reason: string; readonly detail?: string; readonly nodes: number; readonly treeHash: string };

async function replay(name: string, records: readonly Buffer[]): Promise<readonly Outcome[]> {
  const file = join(DIRECTORY, `${name}.bin`);

  writeFileSync(file, Buffer.concat(records));
  const child = Bun.spawn([binary("scx-ops-replay"), file], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  expect(code, stderr).toBe(0);

  // SAFETY: scx-ops-replay prints one JSON object of this shape per record.
  return stdout.split(/\r?\n/u).flatMap((line) => (line.startsWith("{") ? [JSON.parse(line) as Outcome] : []));
}

/** One op that writes a prop, with a value picked by `step` so that two steps differ. */
function writeOf(batch: OpBatch, id: number, info: (typeof PROPS)[number], step: 0 | 1): OpBatch {
  switch (info.kind) {
    case "str":
      return batch.setStr(id, info.id, ["one", "two"][step] ?? "");
    case "color":
      return batch.setColor(id, info.id, step + 1);
    default:
      return batch.setU32(id, info.id, step);
  }
}

/** For each prop: a write, a rewrite, a write in a refused batch and an unset, one record each. */
function storeRecords(node: number, added: readonly (typeof PROPS)[number][]): Buffer[] {
  const records: Buffer[] = [];
  let seq = 1;

  for (const info of added) {
    // The decoder takes a prop of any element type: which type may have it is the writer's check.
    for (const step of [0, 1] as const) records.push(writeOf(new OpBatch(), node, info, step).commit(++seq).record());
    records.push(writeOf(new OpBatch(), node, info, 0).raw(99, [1]).commit(++seq).record());
    records.push(new OpBatch().unset(node, info.id).commit(++seq).record());
  }

  return records;
}

/** The four outcomes of one prop, in the order of storeRecords. */
function expectStored(name: string, outcomes: readonly Outcome[], untouched: string | undefined): void {
  const [first, second, refused, cleared] = outcomes;

  expect(outcomes.map((outcome) => outcome.status), name).toEqual(["applied", "applied", "rejected", "applied"]);
  expect(first?.treeHash, name).not.toBe(untouched);
  expect(second?.treeHash, name).not.toBe(first?.treeHash);
  expect(refused?.treeHash, name).toBe(second?.treeHash);
  expect(cleared?.treeHash, name).toBe(untouched);
}

describe("new props in the tree", () => {
  test("[new-props-stored] each new prop changes the tree hash when written and rewritten, and unset and rollback restore it", async () => {
    const node = nodeId(2);
    const added = PROPS.filter((info) => info.id >= 64);
    const create = new OpBatch().create(node, ElementType.view).insert(1, node).commit(1).record();
    const [created, ...outcomes] = await replay("new-props", [create, ...storeRecords(node, added)]);

    expect(created?.status).toBe("applied");
    expect(added.length).toBeGreaterThan(0);
    expect(outcomes).toHaveLength(added.length * 4);

    for (const [at, info] of added.entries()) expectStored(info.name, outcomes.slice(at * 4, at * 4 + 4), created?.treeHash);
  }, TIMEOUT_MS);
});

const CALLS = join(DIRECTORY, "call-site.js");

/** One case of fixtures/text-input/call-site.ts: what it returned, and the tree after its batch was applied. */
async function callSite(name: string): Promise<{ messages: Record<string, string>; tree: Dump }> {
  await bundleApp(join(FIXTURES, "text-input", "call-site.ts"), CALLS);
  const tree = join(DIRECTORY, `${name}.tree.json`);
  const run = await runJs(DIRECTORY, name, ["--eval", CALLS, "--call", name, "--apply", "--tree", tree]);
  const [call] = stepsOf(run, "call");
  const [applied] = stepsOf(run, "apply");

  if (call?.ok !== true || call.value === undefined) throw new Error(`${name} failed: ${run.stdout}`);

  expect(applied).toMatchObject({ ok: true, status: "applied" });

  // SAFETY: every case returns JSON.stringify of an object of strings.
  return { messages: JSON.parse(call.value) as Record<string, string>, tree: readDump(tree) };
}

describe("call sites", () => {
  test("[prop-wrong-type] a prop on the wrong element type throws, direct or in a style, on create or update, and writes nothing", async () => {
    const { messages, tree } = await callSite("wrongType");

    expect(messages["directCreate"]).toMatch(/^multiline is not a prop of <view> \(node \d+\); it goes on <text_input>$/u);
    expect(messages["directUpdate"]).toMatch(/^value is not a prop of <view>/u);
    expect(messages["directOnInput"]).toMatch(/^selectable is not a prop of <text_input> .* it goes on <text>$/u);
    expect(messages["styleCreate"]).toMatch(/^caretColor is not a prop of <view>/u);
    expect(messages["styleCreateString"]).toMatch(/^fontFamily is not a prop of <view>/u);
    expect(messages["styleUpdate"]).toMatch(/^placeholderColor is not a prop of <text> /u);
    expect(find(tree, "view")?.props).toEqual({});
    expect(find(tree, "text")?.props).toEqual({ width: 10, height: 12 });
    expect(find(tree, "text_input")?.props).toEqual({});
  }, TIMEOUT_MS);

  test("[style-has-only-style-props] an element prop inside style throws and writes nothing", async () => {
    const { messages, tree } = await callSite("styleOnly");

    for (const name of ["value", "textWrap", "key"]) expect(messages[name]).toBe(`${name} is a prop of the element, not of style`);

    expect(find(tree, "text_input")?.props).toEqual({});
    expect(find(tree, "text")?.props).toEqual({});
  }, TIMEOUT_MS);

  test("[text-input-no-children] inserting an element or text into a text_input throws at the call site", async () => {
    const { messages, tree } = await callSite("children");

    for (const name of ["element", "text", "moved"]) expect(messages[name]).toMatch(/^<text_input> takes no children/u);

    expect(find(tree, "text_input")?.children).toEqual([]);
    expect(find(tree, "view")).toBeDefined();
  }, TIMEOUT_MS);

  test("[text-input-no-children] the decoder refuses a child from a raw op buffer and leaves the tree alone", async () => {
    const page = nodeId(2);
    const input = nodeId(3);
    const view = nodeId(4);
    const words = nodeId(5);

    const base = new OpBatch()
      .create(page, ElementType.view)
      .create(input, ElementType.textInput)
      .create(view, ElementType.view)
      .createText(words, "inside")
      .insert(1, page)
      .insert(page, input)
      .insert(page, view)
      .commit(1)
      .record();

    const element = new OpBatch().insert(input, view).commit(2).record();
    const text = new OpBatch().insert(input, words).commit(2).record();
    const outcomes = await replay("text-input-child", [base, element, text]);
    const [applied, ...refused] = outcomes;

    expect(applied?.status).toBe("applied");
    expect(refused).toHaveLength(2);

    for (const outcome of refused) {
      expect(outcome).toMatchObject({ status: "rejected", reason: "text_parent", detail: "op 0 (insert): a text_input takes no children", nodes: applied?.nodes, treeHash: applied?.treeHash });
    }
  }, TIMEOUT_MS);
});
