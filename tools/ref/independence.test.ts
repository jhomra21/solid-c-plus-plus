/**
 * The reference renderer must be written apart from the shader (rows R1 and R43 of README.md; plans/cpu-reference-renderer-design.md
 * section 2, Enforcement 2). Every file of tools/ref belongs to the reference unless it is on the list below. A failure names the
 * file, and the import or the shader's line number. It never prints the shader's line.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const HERE = resolve(import.meta.dir);
const SCHEMA = join(ROOT, "schema", "instance.json");
const SHADERS = join("engine", "gpu", "src", "shaders.cc");

/** The measuring side: it starts processes and reads pictures, and computes no pixel. A new file is covered unless added here. */
const MEASURING: ReadonlySet<string> = new Set(["measure.ts", "measure-scenes.ts", "measure-reference.ts", "apps.ts", "judge.ts", "fixed-scenes.ts", "corpus.ts", "adapter.ts", "caps.ts", "compare.ts", "replay.ts"]);

const LONG = 30;

function files(): string[] {
  return readdirSync(HERE, { recursive: true, withFileTypes: true })
    .flatMap((entry) => (entry.isFile() ? [relative(HERE, join(entry.parentPath, entry.name)).split(sep).join("/")] : []))
    .toSorted();
}

const BELONGING = files().filter((file) => !MEASURING.has(file));

const read = (file: string) => readFileSync(join(HERE, file), "utf8").replaceAll("\r", "");

/** Every module a source names: static imports and re-exports, bare imports, and the calls that load one. */
function specifiers(source: string): string[] {
  const named = [/^\s*(?:import|export)\s[^;'"]*?\bfrom\s*["']([^"']+)["']/gmu, /^\s*import\s*["']([^"']+)["']/gmu];
  const called = /\b(?:import|require)\s*\(\s*([^)]*)\)/gu;
  const found = named.flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match[1] ?? ""));

  // A call with anything but a string names nothing that can be checked, so its argument is reported as it is written.
  return [...found, ...[...source.matchAll(called)].map((match) => (match[1] ?? "").replaceAll(/^["']|["']$/gu, ""))];
}

function allowed(file: string, specifier: string): boolean {
  if (specifier.startsWith("node:")) return true;

  if (specifier === "bun:test") return file.endsWith(".test.ts");

  if (!specifier.startsWith(".")) return false;
  const target = resolve(dirname(join(HERE, file)), specifier);

  return target === SCHEMA || BELONGING.includes(relative(HERE, target).split(sep).join("/"));
}

describe("the reference is written apart from the shader", () => {
  test("[written-apart] its files import only node: modules, each other and schema/instance.json", () => {
    const sources = BELONGING.filter((file) => file.endsWith(".ts"));
    const refused = sources.flatMap((file) => specifiers(read(file)).filter((specifier) => !allowed(file, specifier)).map((specifier) => `tools/ref/${file} imports ${specifier}`));

    expect(sources).toContain("scene.ts");
    expect(sources).toContain("glyph.ts");
    expect(refused).toEqual([]);
  });

  test("[written-apart] no file of it holds a line of the shader longer than 30 characters", () => {
    const lines = readFileSync(join(ROOT, SHADERS), "utf8").split("\n").map((line, at) => ({ text: line.trim(), number: at + 1 }));
    const long = lines.filter((line) => line.text.length > LONG);

    const copied = BELONGING.flatMap((file) => {
      const source = read(file);

      return long.filter((line) => source.includes(line.text)).map((line) => `tools/ref/${file} holds line ${line.number} of ${SHADERS.split(sep).join("/")}`);
    });

    // [independence-real] a moved or emptied shader file would otherwise pass.
    expect(long.length).toBeGreaterThan(50);
    expect(copied).toEqual([]);
  });
});
