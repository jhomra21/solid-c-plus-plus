import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findForbiddenFlags, isBuildFile } from "./build-flags.ts";

const CLI = join(import.meta.dir, "build-flags.ts");

type CliResult = { readonly output: string; readonly exitCode: number };

async function runCli(args: readonly string[]): Promise<CliResult> {
  const child = Bun.spawn(["bun", CLI, ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([child.stdout.text(), child.stderr.text()]);

  return { output: stdout + stderr, exitCode: await child.exited };
}

function flagsIn(text: string, path = "CMakeLists.txt"): string[] {
  return findForbiddenFlags([{ path, text }]).map((hit) => `${hit.line}:${hit.flag}`);
}

describe("build-flags: the fast-math ban (D-58 C)", () => {
  test("reports each banned flag with its line", () => {
    const text = [
      "add_compile_options(-ffast-math)",
      "target_compile_options(a PRIVATE -Ofast)",
      "target_compile_options(a PRIVATE /fp:fast)",
      "set(CMAKE_CXX_FLAGS \"${CMAKE_CXX_FLAGS} -ffp-contract=fast\")",
      "add_compile_options(-funsafe-math-optimizations)",
      "add_compile_options(-ffinite-math-only -fassociative-math -freciprocal-math -ffp-model=fast)",
    ].join("\n");

    expect(flagsIn(text)).toEqual([
      "1:-ffast-math",
      "2:-Ofast",
      "3:/fp:fast",
      "4:-ffp-contract=fast",
      "5:-funsafe-math-optimizations",
      "6:-ffp-model=fast",
      "6:-ffinite-math-only",
      "6:-fassociative-math",
      "6:-freciprocal-math",
    ]);
  });

  test("allows the safe neighbours", () => {
    const text = [
      "add_compile_options(-ffp-contract=off)",
      "add_compile_options(-ffp-contract=on)",
      "add_compile_options(/fp:precise /fp:strict)",
      "add_compile_options(-O2 -O3 -Os -fno-fast-math)",
    ].join("\n");

    expect(flagsIn(text)).toEqual([]);
  });

  test("ignores a CMake comment, not a quoted hash, and reads JSON as written", () => {
    expect(flagsIn("# never use -ffast-math here\nset(x 1) # or -Ofast")).toEqual([]);
    expect(flagsIn('set(flags "-ffast-math # still a flag")')).toEqual(["1:-ffast-math"]);
    expect(flagsIn('{ "cacheVariables": { "CMAKE_CXX_FLAGS": "-ffast-math" } }', "CMakePresets.json")).toEqual(["1:-ffast-math"]);
  });

  test("looks at CMake files only", () => {
    expect(isBuildFile("CMakeLists.txt")).toBe(true);
    expect(isBuildFile("engine/gpu/CMakeLists.txt")).toBe(true);
    expect(isBuildFile("cmake/Deps.cmake")).toBe(true);
    expect(isBuildFile("CMakePresets.json")).toBe(true);
    expect(isBuildFile("engine/tree/src/layout.cc")).toBe(false);
    expect(isBuildFile("deps.lock.json")).toBe(false);
  });
});

describe("build-flags cli", () => {
  test("fails on a file with a banned flag and names it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "build-flags-"));
    const path = join(dir, "CMakeLists.txt");

    try {
      await writeFile(path, "project(x)\nadd_compile_options(-ffast-math)\n");
      const result = await runCli([path]);

      expect(result.exitCode).toBe(1);
      expect(result.output).toContain(`${path}:2  build-flags: \`-ffast-math\` is banned (D-58 C).`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("passes on this repository's own build files", async () => {
    const result = await runCli([]);

    expect(result.output).toBe("");
    expect(result.exitCode).toBe(0);
  });
});
