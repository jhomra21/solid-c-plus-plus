import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { findCmake, hostEnvironment } from "./toolchain.ts";

// End to end: configure a throwaway CMake project that calls scx_dependency against a temporary lock
// file. The failure modes are listed in cmake/Deps.cmake. Downloads use file:// so those cases are
// offline; the two cases that read the real deps.lock.json download the pinned archives.

const DEPS_MODULE = resolve(import.meta.dir, "..", "..", "cmake", "Deps.cmake").replaceAll("\\", "/");
const PAYLOAD = "payload for the deps test";
let payloadSha = "";

type Result = { readonly code: number; readonly output: string };

let workspace = "";
let payloadUrl = "";

function lockFile(entry: string): string {
  return `{"schema":1,"dependencies":{${entry}}}`;
}

function entryFor(name: string, url: string, sha256: string, provides: readonly string[] = []): string {
  const listed = provides.length > 0 ? `,"provides":${JSON.stringify(provides)}` : "";

  return `"${name}":{"version":"1.0.0","url":"${url}","sha256":"${sha256}"${listed}}`;
}

async function configure(name: string, lock: string, dependency: string): Promise<Result> {
  const directory = join(workspace, name);

  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "deps.lock.json"), lock);
  writeFileSync(
    join(directory, "CMakeLists.txt"),
    `cmake_minimum_required(VERSION 3.28)\nproject(deps_probe NONE)\nset(SCX_DEPS_LOCK_FILE "${directory.replaceAll("\\", "/")}/deps.lock.json")\ninclude("${DEPS_MODULE}")\nscx_dependency(${dependency})\nmessage(STATUS "probe source dir: ${"$"}{scx_${dependency}_SOURCE_DIR}")\n`,
  );

  const child = Bun.spawn([await findCmake(), "-G", "Ninja", "-S", directory, "-B", join(directory, "build")], {
    stdout: "pipe",
    stderr: "pipe",
    env: await hostEnvironment(),
  });

  const [out, err] = await Promise.all([child.stdout.text(), child.stderr.text()]);

  return { code: await child.exited, output: out + err };
}

beforeAll(async () => {
  workspace = mkdtempSync(join(tmpdir(), "scx-deps-"));
  const source = join(workspace, "source", "probe-1.0.0");
  const archive = join(workspace, "probe-1.0.0.tar.gz");

  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "payload.txt"), PAYLOAD);
  const tar = Bun.spawn(["tar", "-czf", archive, "-C", join(workspace, "source"), "probe-1.0.0"], { stdout: "pipe", stderr: "pipe" });

  expect(await tar.exited).toBe(0);
  payloadSha = createHash("sha256").update(readFileSync(archive)).digest("hex");
  payloadUrl = `file:///${archive.replaceAll("\\", "/")}`;
});

afterAll(() => rmSync(workspace, { recursive: true, force: true }));

describe("scx_dependency", () => {
  test("accepts a matching hash", async () => {
    const result = await configure("good", lockFile(entryFor("probe", payloadUrl, payloadSha)), "probe");

    const match = /probe source dir: (.+)/u.exec(result.output);

    expect(result.code).toBe(0);
    expect(match?.[1]).toBeDefined();
    expect(existsSync(join(match?.[1]?.trim() ?? "", "payload.txt"))).toBe(true);
  });

  test("refuses a wrong hash with a clear message", async () => {
    const wrong = "0".repeat(64);
    const result = await configure("wrong-hash", lockFile(entryFor("probe", payloadUrl, wrong)), "probe");

    expect(result.code).not.toBe(0);
    expect(result.output).toContain("SHA-256 mismatch for 'probe'");
    expect(result.output).toContain(`expected ${wrong}`);
    expect(result.output).toContain(`actual   ${payloadSha}`);
  });

  test("reports a missing entry and lists the known ones", async () => {
    const result = await configure("missing", lockFile(entryFor("other", payloadUrl, payloadSha)), "probe");

    expect(result.code).not.toBe(0);
    expect(result.output).toContain("no dependency named 'probe'");
    expect(result.output).toContain("Known: other");
  });

  test("reports malformed JSON", async () => {
    const result = await configure("malformed", "{ not json", "probe");

    expect(result.code).not.toBe(0);
    expect(result.output).toContain("is not valid JSON");
  });

  test("reports a download failure", async () => {
    const result = await configure("download", lockFile(entryFor("probe", `${payloadUrl}.nope`, payloadSha)), "probe");

    expect(result.code).not.toBe(0);
    expect(result.output).toContain("download of 'probe' failed");
  });

  test("reports a malformed hash", async () => {
    const result = await configure("short-hash", lockFile(entryFor("probe", payloadUrl, "abc123")), "probe");

    expect(result.code).not.toBe(0);
    expect(result.output).toContain("malformed sha256");
  });

  test("reports an entry that is pending CI", async () => {
    const result = await configure("pending", lockFile('"probe":{"status":"pending-ci","version":"1"}'), "probe");

    expect(result.code).not.toBe(0);
    expect(result.output).toContain("not available yet (status: pending-ci)");
  });

  test("the real lock file's yoga entry downloads and verifies", async () => {
    const lock = await Bun.file(resolve(import.meta.dir, "..", "..", "deps.lock.json")).text();
    const result = await configure("real-yoga", lock, "yoga");

    expect(result.output).toContain("probe source dir:");
    expect(result.code).toBe(0);
  }, 120_000);

  test("accepts an archive that has every file its entry provides", async () => {
    const result = await configure("provides-ok", lockFile(entryFor("probe", payloadUrl, payloadSha, ["payload.txt"])), "probe");

    expect(result.code).toBe(0);
  });

  test("names the files an archive lacks when the entry says it provides them", async () => {
    const lock = lockFile(entryFor("probe", payloadUrl, payloadSha, ["payload.txt", "lib/missing.lib", "include/missing.h"]));
    const result = await configure("provides-missing", lock, "probe");

    expect(result.code).not.toBe(0);
    expect(result.output).toContain("unpacked to");
    expect(result.output).toContain("lib/missing.lib");
    expect(result.output).toContain("include/missing.h");
  });

  test("the real lock file's v8 entry for this OS downloads, verifies and provides its headers and library", async () => {
    const lock = await Bun.file(resolve(import.meta.dir, "..", "..", "deps.lock.json")).text();
    const name = process.platform === "win32" ? "v8_windows_x64" : "v8_macos_arm64";
    const library = process.platform === "win32" ? "lib/v8_monolith.lib" : "lib/libv8_monolith.a";
    const result = await configure(`real-${name}`, lock, name);
    const match = /probe source dir: (.+)/u.exec(result.output);
    const directory = match?.[1]?.trim() ?? "";

    expect(result.code).toBe(0);
    expect(existsSync(join(directory, "include", "v8.h"))).toBe(true);
    expect(existsSync(join(directory, library))).toBe(true);
  }, 300_000);
});
