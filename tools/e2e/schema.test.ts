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
 * 11. A new prop, which the node keeps apart from the first 64, is lost: by the tree dump, by the tree hash,
 *     by a second write, by unset or by the rollback of a refused batch. [new-props-stored]
 */
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { KEY_CODES, NAMED_KEY_BASE, NAMED_KEYS } from "../../schema/generated/keys.ts";
import { Command, ElementType, ENUMS, EventBit, HEADER_WORDS, Opcode, Prop, PROTOCOL_VERSION } from "../../schema/generated/schema.ts";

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

type Ids = Readonly<Record<string, number>>;

type Frozen = {
  readonly protocolVersion: number;
  readonly headerWords: number;
  readonly elementTypes: Ids;
  readonly props: Ids;
  readonly opcodes: Ids;
  readonly eventBits: Ids;
  readonly commands: Ids;
  readonly enums: Readonly<Record<string, readonly string[]>>;
};

/** Every id of commit c6b33e3, the last one before Phase 3. */
function phase2(): Frozen {
  // SAFETY: the fixture is this test's own, written from c6b33e3's generated module.
  return JSON.parse(readFileSync(join("tools", "e2e", "fixtures", "schema", "phase2-ids.json"), "utf8")) as Frozen;
}

describe("Phase 3 schema additions", () => {
  test("[schema-ids-unique] new prop ids count up from 64, and nothing of Phase 2 moved", () => {
    const old = phase2();
    const now = { elementTypes: ElementType, props: Prop, opcodes: Opcode, eventBits: EventBit, commands: Command };

    for (const name of ["elementTypes", "props", "opcodes", "eventBits", "commands"] as const) expect(now[name]).toMatchObject(old[name]);

    for (const [name, values] of Object.entries(old.enums)) {
      expect(Object.entries(ENUMS).find(([entry]) => entry === name)?.[1].slice(0, values.length), name).toEqual<readonly string[]>(values);
    }

    expect(PROTOCOL_VERSION).toBe(old.protocolVersion);
    expect(HEADER_WORDS).toBe(old.headerWords);
    expect(readFileSync(join("engine", "tree", "include", "scx", "tree", "event_buffer.h"), "utf8")).toContain("kEventBufferVersion = 1;");

    const added = Object.entries(Prop).filter(([name]) => !(name in old.props)).map(([, id]): number => id);

    expect(added.toSorted((a, b) => a - b)).toEqual(Array.from({ length: added.length }, (_unused, at) => 64 + at));
    expect(new Set(Object.values(Prop)).size).toBe(Object.values(Prop).length);
    expect(new Set(Object.values(ElementType)).size).toBe(Object.values(ElementType).length);
    expect(new Set(Object.values(EventBit)).size).toBe(Object.values(EventBit).length);
  });

  test("[schema-ids-unique] the generator refuses a new prop that takes an id already used", async () => {
    const root = await workTree("reused-id");

    editProps(root, (text) => text.replace('"id": 65,', '"id": 64,'));
    const run = await generate(root);

    expect(run.code).not.toBe(0);
    expect(run.out).toContain("64");
  }, TIMEOUT_MS);

  test("[prop-wrong-type] the generator refuses a prop on an element type that does not exist", async () => {
    const root = await workTree("unknown-on");

    editProps(root, (text) => text.replace('"on": ["view"]', '"on": ["window"]'));
    const run = await generate(root);

    expect(run.code).not.toBe(0);
    expect(run.out).toContain("unknown element type window");
  }, TIMEOUT_MS);
});

const KEY_EDITS: readonly (readonly [string, string, string, string])[] = [
  ["a duplicate usage id", '"usage": 5,', '"usage": 4,', "duplicate usage id"],
  ["a duplicate key string", '"key": "Tab"', '"key": "Enter"', "duplicate key string"],
  ["a duplicate named key id", '"id": 2, "key": "Tab"', '"id": 1, "key": "Tab"', "duplicate named key id"],
  ["a duplicate code string", '"code": "KeyB"', '"code": "KeyA"', "duplicate code string"],
  ["an unknown field", '"key": "Tab"', '"key": "Tab", "alias": "x"', "has the fields"],
];

describe("key tables", () => {
  for (const [what, from, to, message] of KEY_EDITS) {
    test(`[keys-table] the generator refuses ${what}`, async () => {
      const root = await workTree("keys-" + what.replaceAll(" ", "-"));
      const path = join(root, "schema", "keys.json");
      const text = readFileSync(path, "utf8");

      expect(text).toContain(from);
      writeFileSync(path, text.replace(from, to));
      const run = await generate(root);

      expect(run.code).not.toBe(0);
      expect(run.out).toContain(message);
    }, TIMEOUT_MS);
  }

  test("[keys-table] the C++ and TypeScript tables hold the same entries", () => {
    const header = readFileSync(join("engine", "core", "include", "scx", "core", "keys.h"), "utf8");
    const values = new Map([...header.matchAll(/\b(k\w+) = kNamedKeyBase \+ (\d+),/gu)].map((match) => [match[1], NAMED_KEY_BASE + Number(match[2])]));
    const named = [...header.matchAll(/\.value = NamedKey::(k\w+),\s*\.key = "(\w+)"/gu)].map((match) => [values.get(match[1]), match[2]]);
    const codes = [...header.matchAll(/\.usage = (0x[0-9A-F]+),\s*\.code = "(\w+)"/gu)].map((match) => [Number(match[1]), match[2]]);

    expect(header).toContain("kNamedKeyBase = 0x110000;");
    expect(named).toEqual(NAMED_KEYS.map((entry) => [...entry]));
    expect(codes).toEqual(KEY_CODES.map((entry) => [...entry]));
  });

  test("[keys-table] usage ids and DOM strings are the ones USB HID and UI Events give", () => {
    const codes = new Map(KEY_CODES);

    const expected: readonly (readonly [number, string])[] = [
      [0x04, "KeyA"], [0x1d, "KeyZ"], [0x1e, "Digit1"], [0x27, "Digit0"], [0x28, "Enter"], [0x29, "Escape"],
      [0x4f, "ArrowRight"], [0x50, "ArrowLeft"], [0x51, "ArrowDown"], [0x52, "ArrowUp"], [0x58, "NumpadEnter"],
      [0x64, "IntlBackslash"], [0xe1, "ShiftLeft"], [0xe5, "ShiftRight"],
    ];

    for (const [usage, code] of expected) expect(codes.get(usage), code).toBe(code);

    const keys = NAMED_KEYS.map(([, key]) => key);

    expect(keys).toEqual(expect.arrayContaining(["Enter", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Shift"]));

    for (const [value] of NAMED_KEYS) expect(value).toBeGreaterThan(0x10ffff);
  });
});

afterAll(() => {
  rmSync(WORK, { recursive: true, force: true });
});
