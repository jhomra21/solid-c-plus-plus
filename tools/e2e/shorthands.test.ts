/**
 * End-to-end test of the style shorthands (Phase 2 M4, D-61 Q4): one table in schema/shorthands.json defines each shorthand and what it
 * expands to, and the generator writes both the C++ builder method (engine/tree/include/scx/tree/shorthands.inc) and the TypeScript
 * table (schema/generated/shorthands.ts) that @scx/solid expands when it writes props. The decoder sees only schema props.
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. A table entry expands differently in C++ and in TS (a wrong default, a swapped argument, a missing prop) -> examples/shorthand-lab
 *     builds one element per shorthand (the table's own example arguments) with the C++ builder, and its Solid twin writes the same
 *     elements with the TS style; `--tree` dumps are equal with ids stripped, and every shorthand of the table is in them.
 *  2. A shorthand has the name of a schema prop (`gap`, `fill`, `size` against `width` is fine, `width` is not) -> the generator
 *     refuses the table and writes nothing; the case adds such an entry to a copy of the schema.
 *  3. A shorthand and a prop it expands to are both set on one node -> the one written last wins, in the C++ chain and in the TS object
 *     alike (key order): `size` then `width` and `width` then `size` both give the same dump in the lab and in its twin.
 *  4. A shorthand is removed (or its value becomes undefined) and the prop it set stays -> the next write unsets every prop the old
 *     expansion set and the new one does not: a trace of `size: [38, 22]` to `width: 38` holds one unset (height) and no stale op.
 *  5. Two shorthands, or a shorthand and a prop, set one group (`wFull` and `width`) -> the group's last write wins before the op is
 *     written (the way Element::effective_style works), so a batch never holds both and the diff path agrees with the first write.
 *  6. A shorthand gets a wrong argument (a tuple of the wrong length, a string for a number, NaN, an out-of-range number, an unknown
 *     enum name) -> TypeScript refuses it (a // @ts-expect-error fixture that typecheck compiles) and, past the types, props.ts throws at
 *     the app's own line with the shorthand's name in the message; nothing is written.
 *  7. A typo (`sise`) -> a TypeError that names the key; no op is written.
 *  8. A flag shorthand (`center`, `wFull`) is false or undefined -> it sets nothing, and sets back to true writes it again.
 *  9. The tokens' type fragment (`font: type.title`) writes its three props and no more -> the lab holds one and the dump has exactly
 *     fontSize, fontWeight and lineHeight set.
 * 10. A shorthand edit leaves a generated file stale -> `bun run schema:check` exits 1 and names shorthands.inc, shorthands.ts and
 *     style.ts; a hand edit of one of them is stale alone.
 * 11. The generated Style type changes what compiles -> `bun run typecheck` covers every example and fixture, and a case adds a prop to a
 *     copy of the schema: the generated style.ts of the copy has the new key and the old one is unchanged for the others.
 *
 * Artifacts: artifacts/e2e/shorthands/ (both dumps, the trace of the unset case, the failing generator outputs).
 */
import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { bundleApp } from "../../packages/solid/bundle.ts";

import { PRIMARY, find, flatten, readDump, readText, runExecutable, withoutIds } from "./examples.ts";
import { readTrace, writeFile } from "./script-helpers.ts";

import type { Dump } from "./examples.ts";

const TIMEOUT_MS = 120_000;
const DIRECTORY = join("artifacts", "e2e", "shorthands");
const LAB = "scx-shorthand-lab";
const TWIN = "scx-shorthand-lab-solid";
const INC = join("engine", "tree", "include", "scx", "tree", "shorthands.inc");
const TS = join("schema", "generated", "shorthands.ts");
const STYLE = join("packages", "solid", "src", "style.ts");

mkdirSync(DIRECTORY, { recursive: true });

type TableEntry = { readonly name: string };

function tableNames(root = "."): string[] {
  // SAFETY: schema/shorthands.json is JSON with a shorthands array of named entries (tools/schema/shorthands.ts).
  const file = JSON.parse(readFileSync(join(root, "schema", "shorthands.json"), "utf8")) as { shorthands: TableEntry[] };

  return file.shorthands.map((entry) => entry.name);
}

async function dump(executable: string, scene: string): Promise<string> {
  const tree = join(DIRECTORY, `${executable}-${scene}.tree.json`);
  const run = await runExecutable(executable, ["--scene", scene, "--tree", tree], PRIMARY.environment);

  expect(run.stderr).not.toContain('"type":"error"');
  expect(run.code).toBe(0);

  return tree;
}

describe("the C++ builder and the TS expansion agree", () => {
  for (const scene of ["all", "size-width", "width-size"]) {
    test(`scene ${scene}: the lab and its Solid twin give the same tree, ids aside`, async () => {
      const [cpp, solid] = await Promise.all([dump(LAB, scene), dump(TWIN, scene)]);

      expect(withoutIds(readText(solid))).toBe(withoutIds(readText(cpp)));
    }, TIMEOUT_MS);
  }

  test("every shorthand of the table is in the dump, once, and sets at least one prop", async () => {
    const tree = readDump(await dump(LAB, "all"));

    for (const name of tableNames()) {
      const node = find(tree, name);

      expect(node, name).toBeDefined();
      expect(Object.keys(node?.props ?? {}).length, name).toBeGreaterThan(0);
    }

    expect(flatten(tree).filter((node) => node.key !== null && node.key !== "page").length).toBe(tableNames().length);
  }, TIMEOUT_MS);

  test("font writes size, weight and line height, and nothing else", async () => {
    const tree = readDump(await dump(LAB, "all"));

    expect(find(tree, "font")?.props).toEqual({ font_size: 13, font_weight: 600, line_height: 16.25 });
  }, TIMEOUT_MS);

  test("the last write wins in both orders, in C++ and in TS", async () => {
    const sizeFirst = find(readDump(await dump(TWIN, "size-width")), "box");
    const widthFirst = find(readDump(await dump(TWIN, "width-size")), "box");

    expect(sizeFirst?.props).toEqual({ width: 50, height: 22 });
    expect(widthFirst?.props).toEqual({ width: 38, height: 22 });
  }, TIMEOUT_MS);
});

const tap = (key: string) => ({ step: "pointer", action: "tap", key });

async function runBundle(bundle: string, name: string, steps: readonly object[]) {
  const script = writeFile(join(DIRECTORY, `${name}.script.json`), JSON.stringify(steps));
  const trace = join(DIRECTORY, `${name}.trace.jsonl`);
  const tree = join(DIRECTORY, `${name}.tree.json`);
  const run = await runExecutable(TWIN, ["--bundle", bundle, "--script", script, "--trace", trace, "--tree", tree], PRIMARY.environment);

  return { run, trace: readTrace(trace), tree };
}

/** A one-box app written to artifacts: `style` is the TS text of the box's style. */
async function boxApp(name: string, style: string): Promise<string> {
  const source = writeFile(join(DIRECTORY, "cases", `${name}.tsx`), `import { render } from "@scx/solid";
render(() => <view key="page" style={{ direction: "column" }}><view key="box" style={${style}} /></view>);
`);

  const bundle = join(DIRECTORY, "cases", `${name}.js`);

  await bundleApp(source, bundle);

  return bundle;
}

describe("a style that changes", () => {
  test("a shorthand that goes away unsets what it set and the new one does not; no stale op", async () => {
    const bundle = join(DIRECTORY, "toggle.js");

    await bundleApp(join("tools", "e2e", "fixtures", "shorthands", "toggle.tsx"), bundle);
    const { run, trace } = await runBundle(bundle, "toggle", [tap("btn"), tap("btn"), tap("btn"), tap("btn")]);
    const batches = trace.filter((line) => line.type === "batch").map((line) => line.ops);

    expect(run.code).toBe(0);
    expect(batches).toEqual([
      // { size: [38, 22], center: true } -> { width: 38, center: false }: height, align_items, justify_content.
      { unset: 3, commit: 1 },
      // center back to true: two enum writes.
      { set_u32: 2, commit: 1 },
      // { width: 38, center: true } -> { width: 50, wFull: true }: width_percent set; width, align_items, justify_content unset.
      { set_f32: 1, unset: 3, commit: 1 },
      // { width: 50, wFull: true } -> { wFull: true, width: 50 }: width back, width_percent unset.
      { set_f32: 1, unset: 1, commit: 1 },
    ]);
  }, TIMEOUT_MS);

  test("a group's last write wins before the op is written: the first write and the diff path give the same box", async () => {
    const toggled = await runBundle(join(DIRECTORY, "toggle.js"), "toggle-three", [tap("btn"), tap("btn"), tap("btn")]);
    const first = await runBundle(await boxApp("wfull-last", "{ width: 50, wFull: true }"), "wfull-last", []);
    const second = await runBundle(await boxApp("width-last", "{ wFull: true, width: 50 }"), "width-last", []);
    const props = (path: string) => find(readDump(path), "box")?.props;

    expect(props(first.tree)).toEqual({ width_percent: 100 });
    expect(props(second.tree)).toEqual({ width: 50 });
    expect(props(toggled.tree)).toEqual({ width_percent: 100 });
    expect(find(readDump(toggled.tree), "btn")).toBeDefined();
  }, TIMEOUT_MS);

  test("a flag that is false or undefined sets nothing", async () => {
    const { run, tree } = await runBundle(await boxApp("flags", "{ center: false, wFull: undefined, hFull: false }"), "flags", []);

    expect(run.code).toBe(0);
    expect(find(readDump(tree), "box")?.props).toEqual({});
  }, TIMEOUT_MS);
});

describe("a wrong argument is refused at the app's own line, and nothing is written", () => {
  const cases = [
    { name: "pair too short", style: "{ size: [1] }", message: /size expects 2 values, got 1/u },
    { name: "pair too long", style: "{ size: [1, 2, 3] }", message: /size expects 2 values, got 3/u },
    { name: "string for a number", style: '{ size: [1, "2"] }', message: /height expects a number/u },
    { name: "NaN", style: "{ size: [Number.NaN, 2] }", message: /width must be a finite number/u },
    { name: "not an array", style: "{ size: 5 }", message: /size expects an array of 2 values/u },
    { name: "unknown enum name", style: '{ align: "middle" }', message: /alignItems expects one of/u },
    { name: "flag that is not a boolean", style: '{ center: "yes" }', message: /center expects true or false/u },
    { name: "text style without a field", style: "{ font: { size: 13, weight: 600 } }", message: /font\.lineHeight expects a number/u },
    { name: "font size out of range", style: "{ font: { size: 0, weight: 400, lineHeight: 10 } }", message: /font: fontSize must be at least/u },
    { name: "a typo, with an array", style: "{ sise: [1, 2] }", message: /sise.* is not an scx prop or shorthand/u },
    { name: "a typo, with a number", style: "{ sise: 3 }", message: /sise.* is not an scx prop/u },
  ] as const;

  for (const entry of cases) {
    test(entry.name, async () => {
      const slug = entry.name.replaceAll(/[^a-z]+/gu, "-");
      const { run, tree } = await runBundle(await boxApp(`bad-${slug}`, entry.style), `bad-${slug}`, []);
      const errors = run.stderr.split(/\r?\n/u).filter((line) => line.startsWith('{"type":"error"'));

      expect(errors.length).toBe(1);
      expect(errors[0]).toContain('"stage":"load"');
      expect(errors[0]).toMatch(entry.message);
      expect(run.code).toBe(1);
      // The view of the page was never decorated with the bad box's props.
      const box: Dump | undefined = existsSync(tree) ? find(readDump(tree), "box") : undefined;

      expect(box?.props ?? {}).toEqual({});
    }, TIMEOUT_MS);
  }
});

type Run = { readonly code: number; readonly out: string };

async function generate(root: string, ...flags: string[]): Promise<Run> {
  const child = Bun.spawn(["bun", "tools/schema/generate.ts", ...flags], { stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_SCHEMA_ROOT: root } });
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  return { code, out: stdout + stderr };
}

async function workTree(name: string, generated = true): Promise<string> {
  const root = join(DIRECTORY, "schemas", name);

  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  cpSync("schema", join(root, "schema"), { recursive: true, filter: (source) => !source.includes("generated") });

  if (generated && (await generate(root)).code !== 0) throw new Error("the generator failed on a clean copy");

  return root;
}

type TableFile = { shorthands: { name: string; doc: string; params: { name: string }[]; sets: [string, string | number][] }[] };

function editTable(root: string, edit: (file: TableFile) => void): void {
  const path = join(root, "schema", "shorthands.json");
  // SAFETY: schema/shorthands.json has this shape (tools/schema/shorthands.ts ShorthandsFile).
  const file = JSON.parse(readFileSync(path, "utf8")) as TableFile;

  edit(file);
  writeFileSync(path, JSON.stringify(file, null, 2));
}

describe("the table and its generated files", () => {
  for (const name of ["gap", "fill", "width", "radius"]) {
    test(`a shorthand named like the prop ${name} is refused, and nothing is written`, async () => {
      const root = await workTree(`named-${name}`, false);

      editTable(root, (file) => {
        const copy = structuredClone(file.shorthands[0]!);

        copy.name = name;
        file.shorthands.push(copy);
      });
      const run = await generate(root);

      expect(run.code).not.toBe(0);
      expect(run.out).toContain(name);
      expect(existsSync(join(root, INC))).toBe(false);
      expect(existsSync(join(root, TS))).toBe(false);
    }, TIMEOUT_MS);
  }

  test("a shorthand that sets a prop that does not exist is refused", async () => {
    const root = await workTree("unknown-prop", false);

    editTable(root, (file) => { file.shorthands[0]!.sets[0] = ["sparkle", "$width"]; });
    const run = await generate(root);

    expect(run.code).not.toBe(0);
    expect(run.out).toContain("sparkle");
  }, TIMEOUT_MS);

  test("a table edit makes the builder methods, the TS table and Style stale", async () => {
    const root = await workTree("edited");

    editTable(root, (file) => {
      const grow = file.shorthands.find((entry) => entry.name === "grow")!;

      grow.doc = "Flex grow factor, edited.";
      grow.params[0]!.name = "factor";
      grow.sets[0] = ["flex_grow", "$factor"];
    });
    const check = await generate(root, "--check");

    expect(check.code).toBe(1);
    expect(check.out).toContain("shorthands.inc");
    expect(check.out).toContain("shorthands.ts");
    expect(check.out).toContain("style.ts");
  }, TIMEOUT_MS);

  for (const [label, file] of [["the builder methods", INC], ["the TS table", TS], ["Style", STYLE]] as const) {
    test(`a hand edit of ${label} is stale, and only that file`, async () => {
      const root = await workTree(`hand-${label.replaceAll(" ", "-")}`);

      writeFileSync(join(root, file), readFileSync(join(root, file), "utf8") + "\n// edited by hand\n");
      const check = await generate(root, "--check");
      const stale = check.out.split(/\r?\n/u).filter((line) => line.startsWith("stale:"));

      expect(check.code).toBe(1);
      expect(stale.length).toBe(1);
      expect(stale[0]).toContain(file.replaceAll("\\", "/").split("/").at(-1) ?? file);
    }, TIMEOUT_MS);
  }

  test("a new prop in the schema appears in the generated Style with its range, and nothing else changes", async () => {
    const root = await workTree("new-prop");
    const before = readFileSync(join(root, STYLE), "utf8");
    const path = join(root, "schema", "props.json");
    // SAFETY: schema/props.json is a JSON object with a props array of prop definitions (tools/schema/model.ts).
    const props = JSON.parse(readFileSync(path, "utf8")) as { props: Record<string, string | number | boolean>[] };
    const ids = props.props.map((prop) => Number(prop["id"]));

    props.props.push({ name: "glow", id: Math.max(...ids) + 1, kind: "f32", min: 0, max: 9 });
    writeFileSync(path, JSON.stringify(props, null, 2));
    const run = await generate(root);
    const after = readFileSync(join(root, STYLE), "utf8");

    expect(run.code).toBe(0);
    expect(after).toContain("glow?: number;");
    expect(after).toContain("@maximum 9");
    expect(after.split("\n").filter((line) => !before.split("\n").includes(line)).length).toBeLessThanOrEqual(8);
    expect(before.split("\n").filter((line) => !after.split("\n").includes(line))).toEqual([]);
  }, TIMEOUT_MS);

  test("the repository's own generated files are current", async () => {
    const check = await generate(".", "--check");

    expect(check.out).toContain("up to date");
    expect(check.code).toBe(0);
  }, TIMEOUT_MS);
});
