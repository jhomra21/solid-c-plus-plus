/**
 * End-to-end test of `bun run schema:check`: the generator runs for real against a copy of the schema
 * (SCX_SCHEMA_ROOT), and the stale check must notice every way the checked-in files can fall behind.
 *
 * Ways this can fail, written before the code (D-18), and the case that catches each:
 *
 *  1. The checked-in files are not what the generator makes (someone edited the JSON and forgot to run it)
 *     -> "the repository's own files are current" runs the real check.
 *  2. A schema edit leaves the C++ header or the TS module stale -> an edited prop makes the check exit 1 and
 *     name both files.
 *  3. Someone hand-edits a generated file -> the check exits 1 and names only that file.
 *  4. A generated file is missing -> the check exits 1.
 *  5. The generator is not deterministic -> two runs write identical bytes.
 *  6. The schema itself is malformed (a duplicate prop id) -> the generator exits non-zero with a message and
 *     writes nothing.
 *
 * Phase 3 M0: every schema addition of Phase 3 lands at once, accepted and ignored by the engine
 * (plans/phase-3-design.md, M0). Ways it can fail, written before the code (D-18). The cases that need no
 * engine are in this file, the others in tools/e2e/text-input.test.ts. Row 7 is the first case above.
 *
 *  1. A new prop id collides with or reuses an old one, or an old element type, prop, op code or event bit
 *     moves. [schema-ids-unique]
 *  2. A Phase 2 bundle built before M0, with the Solid runtime script of its time, stops working, or gives
 *     another tree or picture. [old-bundle-still-runs]
 *  3. A prop on the wrong element type is accepted: directly or in a style, on create or on update, or `on`
 *     names an element type that does not exist. [prop-wrong-type]
 *  4. A new prop changes a picture before its milestone. [ignored-props-paint-nothing]
 *  5. A text_input is created and breaks layout or paint: it is not sized as an empty view, or draws glyphs
 *     or another box. [text-input-inert]
 *  6. Native and WASM decode the additions differently. [rule:backends-agree]
 *  7. The generated files drift from the JSON (bun run schema:check).
 *  8. A text_input gets a child, element or text: by Solid at the call site, or by a raw op buffer in the
 *     decoder. [text-input-no-children]
 *  9. keys.json holds a duplicate or unknown entry and the generator takes it, the C++ and TS tables
 *     disagree, or a string or usage id is not the one its source gives. [keys-table]
 * 10. An element prop is accepted by the Style type, or inside `style` at run time.
 *     [style-has-only-style-props]
 */
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const WORK = join("artifacts", "e2e", "schema");
const CPP = join("engine", "tree", "include", "scx", "tree", "schema.h");
const TS = join("schema", "generated", "schema.ts");
const TIMEOUT_MS = 60_000;

type Run = { readonly code: number; readonly out: string };

async function generate(root: string | undefined, ...flags: string[]): Promise<Run> {
  const environment = root === undefined ? process.env : { ...process.env, SCX_SCHEMA_ROOT: root };
  const child = Bun.spawn(["bun", "tools/schema/generate.ts", ...flags], { stdout: "pipe", stderr: "pipe", env: environment });
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  return { code, out: stdout + stderr };
}

/** A fresh copy of the schema inputs, with the generated files made by the generator itself. */
async function workTree(name: string): Promise<string> {
  const root = join(WORK, name);

  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  cpSync("schema", join(root, "schema"), { recursive: true, filter: (source) => !source.includes("generated") });
  const made = await generate(root);

  if (made.code !== 0) throw new Error("the generator failed on a clean copy: " + made.out);

  return root;
}

function editProps(root: string, edit: (text: string) => string): void {
  const path = join(root, "schema", "props.json");

  writeFileSync(path, edit(readFileSync(path, "utf8")));
}

describe("schema:check", () => {
  test("the repository's own files are current", async () => {
    const run = await generate(undefined, "--check");

    expect(run.out).toContain("up to date");
    expect(run.code).toBe(0);
  }, TIMEOUT_MS);

  test("a fresh copy checks clean, and generating twice writes the same bytes", async () => {
    const root = await workTree("clean");
    const first = [readFileSync(join(root, CPP), "utf8"), readFileSync(join(root, TS), "utf8")];
    const again = await generate(root);

    expect(again.out).not.toContain("wrote");
    expect((await generate(root, "--check")).code).toBe(0);
    expect([readFileSync(join(root, CPP), "utf8"), readFileSync(join(root, TS), "utf8")]).toEqual(first);
    expect(first[0]).toBe(readFileSync(CPP, "utf8"));
    expect(first[1]).toBe(readFileSync(TS, "utf8"));
  }, TIMEOUT_MS);

  test("a schema edit makes both generated files stale", async () => {
    const root = await workTree("edited");

    editProps(root, (text) => text.replace('"default": 14', '"default": 15'));
    const run = await generate(root, "--check");

    expect(run.code).toBe(1);
    expect(run.out).toContain("schema.h");
    expect(run.out).toContain("schema.ts");
  }, TIMEOUT_MS);

  test("a hand edit of the TS module is stale, and only that file", async () => {
    const root = await workTree("hand-edit");

    writeFileSync(join(root, TS), readFileSync(join(root, TS), "utf8") + "export const extra = 1;\n");
    const run = await generate(root, "--check");

    expect(run.code).toBe(1);
    expect(run.out).toContain("schema.ts");
    expect(run.out).not.toContain("schema.h");
  }, TIMEOUT_MS);

  test("a missing generated file is stale", async () => {
    const root = await workTree("missing");

    rmSync(join(root, CPP));
    const run = await generate(root, "--check");

    expect(run.code).toBe(1);
    expect(run.out).toContain("schema.h");
  }, TIMEOUT_MS);

  test("a malformed schema fails and writes nothing", async () => {
    const root = join(WORK, "malformed");

    rmSync(root, { recursive: true, force: true });
    mkdirSync(root, { recursive: true });
    cpSync("schema", join(root, "schema"), { recursive: true, filter: (source) => !source.includes("generated") });
    editProps(root, (text) => text.replace('"id": 2,', '"id": 1,'));
    const run = await generate(root);

    expect(run.code).not.toBe(0);
    expect(run.out.length).toBeGreaterThan(0);
    expect(existsSync(join(root, CPP))).toBe(false);
  }, TIMEOUT_MS);
});

afterAll(() => {
  rmSync(WORK, { recursive: true, force: true });
});
