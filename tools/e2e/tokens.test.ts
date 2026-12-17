/**
 * End-to-end test of @scx/tokens (Phase 2 M4): schema/tokens.json generates packages/tokens/src/generated.ts and
 * engine/core/include/scx/core/tokens.h (scx::tok). The values are Rune's (crates/rune-core/src/tok.rs); the hello comments cite them.
 *
 * Ways this can fail, written before the code (D-18), and the check that catches each:
 *
 *  1. The C++ and the TS values drift -> both are generated from one file; `bun run schema:check` fails when either is stale, and a
 *     case reads both outputs, parses every color and number, and compares them one by one.
 *  2. A value is not Rune's (a wrong 8-bit conversion of an OKLCH color) -> the dark values equal the ones Rune's own --tree dump
 *     reports (tools/e2e/fixtures/rune-hello/*.tree.json: the page, the title text color, the switch off and on, the knob), and the
 *     OKLCH to sRGB conversion that made the light values reproduces those five dark values from their OKLCH source first.
 *  3. A color is malformed (five hex digits, no #, alpha out of range) or a theme lacks a key the other has -> the generator refuses the
 *     file and writes nothing; one case per mistake on a copy of the schema.
 *  4. A type entry has no line height, or its weight or size is outside the schema's range (font_size 1 to 1024, font_weight 1 to 1000)
 *     -> the generator refuses it, so a token can never throw in props.ts later.
 *  5. A token is not a style fragment -> `{ font: type.title }` and `{ ...type.title }` style forms compile (a fixture), and the tree of
 *     hello (C++ `font(tok::type::kTitle)`) and of the Solid hello equal each other.
 *  6. The tokens are bundled twice (the token package and an app each carry the generated tables) -> the app bundle holds each token
 *     string once (primitives.test.ts counts it for hello; here for the light theme fixture).
 *  7. The light theme is wrong where nobody looks -> no example draws it, so a fixture (tools/e2e/fixtures/tokens/light.tsx) draws the
 *     light tokens as fills, and the dump holds the generated values.
 *
 * Artifacts: artifacts/e2e/tokens/ (the parsed values of both outputs side by side, the conversion table).
 */
import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { accent, theme, type } from "../../packages/tokens/src/index.ts";
import { bundleApp } from "../../packages/solid/bundle.ts";

import { PRIMARY, find, readDump, runExecutable } from "./examples.ts";

import type { Dump } from "./examples.ts";

const TIMEOUT_MS = 120_000;
const DIRECTORY = join("artifacts", "e2e", "tokens");
const HEADER = join("engine", "core", "include", "scx", "core", "tokens.h");
const RUNE = join("tools", "e2e", "fixtures", "rune-hello");

mkdirSync(DIRECTORY, { recursive: true });

/** Rune's sources (crates/rune-core/src/tok.rs): oklch(l, c, h) with an alpha, for the ten colors. */
const SOURCES = {
  dark: { bg: [0.185, 0.004, 265, 1], text: [0.955, 0.003, 265, 1], controlOff: [1, 0, 0, 0.085], knob: [0.985, 0, 0, 1] },
  light: { bg: [0.958, 0.004, 265, 1], text: [0.225, 0.006, 265, 1], controlOff: [0.2, 0.01, 265, 0.24], knob: [1, 0, 0, 1] },
  accentDark: [0.66, 0.17, 256, 1],
  accentLight: [0.6, 0.17, 256, 1],
} as const;

/** OKLCH to 8-bit sRGB, the conversion Rune's renderer does (Bjorn Ottosson's matrices, sRGB transfer, round to nearest). */
function toHex([lightness, chroma, hue, alpha]: readonly number[]): string {
  const radians = ((hue ?? 0) * Math.PI) / 180;
  const a = (chroma ?? 0) * Math.cos(radians);
  const b = (chroma ?? 0) * Math.sin(radians);
  const l = ((lightness ?? 0) + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = ((lightness ?? 0) - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = ((lightness ?? 0) - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];

  const byte = (value: number) => {
    const clamped = Math.min(1, Math.max(0, value));
    const encoded = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;

    return Math.round(encoded * 255);
  };

  const channels = [...linear.map(byte), Math.round((alpha ?? 1) * 255)];

  return `#${channels.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function cppColors(block: string): string[] {
  return [...block.matchAll(/unpack_rgba8\(0x([0-9a-f]{8})\)/gu)].map((match) => `#${match[1]}`);
}

function section(source: string, start: string, end: string): string {
  const from = source.indexOf(start);

  return source.slice(from, source.indexOf(end, from));
}

describe("the generated values", () => {
  test("the C++ header and the TS module hold the same ten colors and four type styles", () => {
    const header = readFileSync(HEADER, "utf8");
    const dark = cppColors(section(header, "kDark =", "kLight ="));
    const light = cppColors(section(header, "kLight =", "kAccentDark"));
    const accents = cppColors(section(header, "kAccentDark", "namespace type"));
    const ts = { dark: Object.values(theme.dark), light: Object.values(theme.light), accents: [accent.dark, accent.light] };
    const numbers = [...section(header, "namespace type", "}  // namespace type").matchAll(/\.size = ([0-9.]+)F, \.weight = ([0-9.]+)F, \.line_height = ([0-9.]+)F/gu)].map((match) => [Number(match[1]), Number(match[2]), Number(match[3])]);

    writeFileSync(join(DIRECTORY, "values.json"), JSON.stringify({ cpp: { dark, light, accents, numbers }, ts }, null, 2));
    expect(dark).toEqual(ts.dark);
    expect(light).toEqual(ts.light);
    expect(accents).toEqual(ts.accents);
    expect(numbers).toEqual(Object.values(type).map((style) => [style.size, style.weight, style.lineHeight]));
  });

  test("the line height of every style is 1.25 times its size, as Rune computes it", () => {
    for (const style of Object.values(type)) expect(Number(style.lineHeight)).toBe(style.size * 1.25);
  });
});

describe("the values are Rune's", () => {
  test("every color is the 8-bit result of its OKLCH source", () => {
    const table = {
      dark: Object.fromEntries(Object.entries(SOURCES.dark).map(([name, source]) => [name, toHex(source)])),
      light: Object.fromEntries(Object.entries(SOURCES.light).map(([name, source]) => [name, toHex(source)])),
      accentDark: toHex(SOURCES.accentDark),
      accentLight: toHex(SOURCES.accentLight),
    };

    writeFileSync(join(DIRECTORY, "conversion.json"), JSON.stringify(table, null, 2));
    expect(table.dark).toEqual(theme.dark);
    expect(table.light).toEqual(theme.light);
    expect(table.accentDark).toBe(accent.dark);
    expect(table.accentLight).toBe(accent.light);
  });

  test("the dark values equal the ones Rune's own --tree dump of hello reports", () => {
    const off = readFileSync(join(RUNE, "hello-default-x1.tree.json"), "utf8");
    const on = readFileSync(join(RUNE, "hello-on-x1.tree.json"), "utf8");

    for (const dump of [off, on]) {
      expect(dump).toContain(`"fill": "${theme.dark.bg}"`);
      expect(dump).toContain(`"color": "${theme.dark.text}"`);
      expect(dump).toContain(`"fill": "${theme.dark.knob}"`);
    }

    expect(off).toContain(`"fill": "${theme.dark.controlOff}"`);
    expect(on).toContain(`"fill": "${accent.dark}"`);
  });
});

type Generated = { readonly code: number; readonly out: string };

async function generate(root: string, ...flags: string[]): Promise<Generated> {
  const child = Bun.spawn(["bun", "tools/schema/generate.ts", ...flags], { stdout: "pipe", stderr: "pipe", env: { ...process.env, SCX_SCHEMA_ROOT: root } });
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  return { code, out: stdout + stderr };
}

function copyOfSchema(name: string): string {
  const root = join(DIRECTORY, name);

  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  cpSync("schema", join(root, "schema"), { recursive: true, filter: (source) => !source.includes("generated") });

  return root;
}

function edited(root: string, edit: (file: TokensJson) => void): void {
  const path = join(root, "schema", "tokens.json");
  // SAFETY: schema/tokens.json is JSON of this shape (tools/schema/tokens.ts TokensFile).
  const file = JSON.parse(readFileSync(path, "utf8")) as TokensJson;

  edit(file);
  writeFileSync(path, JSON.stringify(file, null, 2));
}

type Entry = { value: string; doc: string };

type TokensJson = {
  themes: Record<string, Record<string, Entry>>;
  accent: Record<string, Entry>;
  type: Record<string, { size: number; weight: number; line_height?: number; doc: string }>;
};

describe("the generator refuses a bad tokens file and writes nothing", () => {
  const cases: readonly { readonly name: string; readonly edit: (file: TokensJson) => void; readonly message: RegExp }[] = [
    { name: "five hex digits", edit: (file) => { file.themes["dark"]!["bg"]!.value = "#12131"; }, message: /bg/u },
    { name: "no hash", edit: (file) => { file.themes["dark"]!["text"]!.value = "eff0f2ff"; }, message: /text/u },
    { name: "alpha written as a name", edit: (file) => { file.accent["dark"]!.value = "#4392f7zz"; }, message: /accent/u },
    { name: "a theme lacks a key the other has", edit: (file) => { delete file.themes["light"]!["knob"]; }, message: /different colors/u },
    { name: "a type without a line height", edit: (file) => { delete file.type["title"]!.line_height; }, message: /line_height/u },
    { name: "a font weight outside the schema's range", edit: (file) => { file.type["body"]!.weight = 5000; }, message: /weight/u },
    { name: "a font size outside the schema's range", edit: (file) => { file.type["label"]!.size = 0; }, message: /size/u },
  ];

  for (const entry of cases) {
    test(entry.name, async () => {
      const root = copyOfSchema(`bad-${entry.name.replaceAll(/[^a-z]+/gu, "-")}`);

      edited(root, entry.edit);
      const run = await generate(root);

      expect(run.code).not.toBe(0);
      expect(run.out).toMatch(entry.message);
      expect(existsSync(join(root, "packages", "tokens", "src", "generated.ts"))).toBe(false);
      expect(existsSync(join(root, HEADER))).toBe(false);
    }, TIMEOUT_MS);
  }

  test("a token edit makes both generated files stale, and only them", async () => {
    const root = copyOfSchema("stale");

    expect((await generate(root)).code).toBe(0);
    edited(root, (file) => { file.type["body"]!.size = 14; file.type["body"]!.line_height = 17.5; });
    const check = await generate(root, "--check");

    expect(check.code).toBe(1);
    expect(check.out).toContain("tokens.h");
    expect(check.out).toContain("generated.ts");
    expect(check.out).not.toContain("schema.h");
  }, TIMEOUT_MS);
});

function fillOf(dump: Dump, key: string): string | number | undefined {
  return find(dump, key)?.props?.["fill"];
}

describe("tokens are style fragments", () => {
  test("the light theme, drawn, holds the generated fills; the bundle holds each token string once", async () => {
    const bundle = join(DIRECTORY, "light.js");
    const tree = join(DIRECTORY, "light.tree.json");

    await bundleApp(join("tools", "e2e", "fixtures", "tokens", "light.tsx"), bundle, "app");
    const source = readFileSync(bundle, "utf8");
    const run = await runExecutable("scx-hello-solid", ["--bundle", bundle, "--tree", tree], PRIMARY.environment);
    const dump = readDump(tree);

    expect(run.code).toBe(0);
    expect(["page", "text", "off", "knob", "accent"].map((key) => fillOf(dump, key))).toEqual([theme.light.bg, theme.light.text, theme.light.controlOff, theme.light.knob, accent.light]);

    for (const value of [theme.light.bg, theme.light.text, theme.light.controlOff, theme.light.knob, accent.light]) {
      expect(source.split(value).length - 1).toBe(1);
    }
  }, TIMEOUT_MS);
});
