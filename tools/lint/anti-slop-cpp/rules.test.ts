import { describe, expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { requireLlvmTool } from "../llvm.ts";

const CLI = join(import.meta.dir, "cli.ts");
const FIXTURES = join(import.meta.dir, "fixtures");

type CliResult = { readonly output: string; readonly exitCode: number };

type FixtureCase = { readonly rule: string; readonly files: readonly string[] };

const CASES: readonly FixtureCase[] = [
  { rule: "complexity", files: ["input.cpp", "methods.cpp", "small.h"] },
  { rule: "require-readable-spacing", files: ["clean.cpp", "input.cpp"] },
  { rule: "require-safety-comment-for-cast", files: ["input.cpp"] },
  { rule: "no-chained-casts", files: ["input.cpp"] },
  { rule: "no-unknown-types", files: ["input.cpp"] },
  { rule: "no-runtime-type-inspection", files: ["input.cpp"] },
  { rule: "no-accumulate-copy", files: ["input.cpp"] },
  { rule: "no-mocking-framework", files: ["input.cpp"] },
  { rule: "no-inline-assembly", files: ["input.cpp", "engine/simd/kernel.cpp", "engine/simd_not/other.cpp"] },
  { rule: "require-perf-comment-for-hot-path-types", files: ["engine/tree/src/layout.cc", "engine/text/src/text_cache.h", "engine/tree/src/not_hot.cc"] },
  { rule: "require-perf-comment-for-branch-hint", files: ["input.cpp"] },
  { rule: "restrict-concurrency-primitives", files: ["input.cpp", "engine/gpu/src/renderer.cc", "engine/gpu/src/renderer_new.cc"] },
  { rule: "require-size-static-assert", files: ["engine/gpu/include/scx/gpu/layouts.h", "engine/tree/layouts.h"] },
  { rule: "restrict-layer-includes", files: ["engine/edit/src/model.cc", "engine/edit-cli/other.cc"] },
];

async function runCli(cwd: string, args: readonly string[]): Promise<CliResult> {
  const child = Bun.spawn(["bun", CLI, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([child.stdout.text(), child.stderr.text()]);
  const exitCode = await child.exited;

  return { output: stdout + stderr, exitCode };
}

async function expectedOutput(rule: string): Promise<string> {
  return readFile(join(FIXTURES, rule, "expected.txt"), "utf8");
}

describe("fixtures", () => {
  for (const { rule, files } of CASES) {
    test(`${rule} reports exactly the expected diagnostics`, async () => {
      const expected = await expectedOutput(rule);
      const result = await runCli(join(FIXTURES, rule), ["--rule", rule, ...files]);

      expect(result.output).toBe(expected);
      expect(result.exitCode).toBe(expected === "" ? 0 : 1);
    });
  }

  test("clean spacing fixture has no diagnostics", async () => {
    const result = await runCli(join(FIXTURES, "require-readable-spacing"), ["clean.cpp"]);

    expect(result.output).toBe("");
    expect(result.exitCode).toBe(0);
  });
});

describe("require-readable-spacing --fix", () => {
  const spacing = join(FIXTURES, "require-readable-spacing");

  async function fixInScratch(): Promise<{ readonly dir: string; readonly path: string }> {
    const dir = await mkdtemp(join(tmpdir(), "anti-slop-cpp-"));
    const path = join(dir, "input.cpp");
    await cp(join(spacing, "input.cpp"), path);

    return { dir, path };
  }

  test("produces the expected file, then a second run changes nothing", async () => {
    const { dir, path } = await fixInScratch();

    try {
      const first = await runCli(dir, ["--fix", "--rule", "require-readable-spacing", "input.cpp"]);
      const afterFirst = await readFile(path, "utf8");
      const second = await runCli(dir, ["--fix", "--rule", "require-readable-spacing", "input.cpp"]);
      const afterSecond = await readFile(path, "utf8");

      expect(first.output).toBe("");
      expect(first.exitCode).toBe(0);
      expect(afterFirst).toBe(await readFile(join(spacing, "input.fixed.cpp"), "utf8"));
      expect(second.exitCode).toBe(0);
      expect(afterSecond).toBe(afterFirst);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("inserts only whitespace", async () => {
    const original = await readFile(join(spacing, "input.cpp"), "utf8");
    const fixed = await readFile(join(spacing, "input.fixed.cpp"), "utf8");

    expect(fixed.replaceAll(/\s+/gu, "")).toBe(original.replaceAll(/\s+/gu, ""));
  });
});

describe("clang-format compatibility", () => {
  const spacing = join(FIXTURES, "require-readable-spacing");
  const CONFIG = join(import.meta.dir, "..", "..", "..", ".clang-format");

  async function clangFormat(dir: string, args: readonly string[]): Promise<CliResult> {
    const tool = await requireLlvmTool("clang-format");
    const child = Bun.spawn([tool, `--style=file:${CONFIG}`, ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr] = await Promise.all([child.stdout.text(), child.stderr.text()]);

    return { output: stdout + stderr, exitCode: await child.exited };
  }

  test("fix, clang-format, lint again: no diagnostics and no further changes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "anti-slop-cpp-"));
    const path = join(dir, "input.cpp");

    try {
      await cp(join(spacing, "input.cpp"), path);
      await runCli(dir, ["--fix", "--rule", "require-readable-spacing", "input.cpp"]);
      await clangFormat(dir, ["-i", "input.cpp"]);
      const formatted = await readFile(path, "utf8");
      const lintAgain = await runCli(dir, ["--rule", "require-readable-spacing", "input.cpp"]);
      await runCli(dir, ["--fix", "--rule", "require-readable-spacing", "input.cpp"]);
      await clangFormat(dir, ["-i", "input.cpp"]);

      expect(lintAgain.output).toBe("");
      expect(lintAgain.exitCode).toBe(0);
      expect(await readFile(path, "utf8")).toBe(formatted);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("the expected fixed fixture and the clean fixture are already formatted", async () => {
    for (const name of ["input.fixed.cpp", "clean.cpp"]) {
      const result = await clangFormat(spacing, ["--dry-run", "--Werror", name]);

      expect(result.output).toBe("");
      expect(result.exitCode).toBe(0);
    }
  });
});

describe("cli behavior", () => {
  test("skips Objective-C++ files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "anti-slop-cpp-"));

    try {
      await writeFile(join(dir, "view.mm"), "@interface A\n@end\nint f() { return reinterpret_cast<int*>(0) != 0; }\n");
      const result = await runCli(dir, ["view.mm"]);

      expect(result.output).toBe("");
      expect(result.exitCode).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("rejects an unknown rule name", async () => {
    const result = await runCli(FIXTURES, ["--rule", "nope", "x.cpp"]);

    expect(result.exitCode).toBe(2);
    expect(result.output).toContain("Unknown rule: nope");
  });
});
