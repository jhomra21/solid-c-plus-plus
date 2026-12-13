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

function entryWithMirrors(name: string, url: string, sha256: string, mirrors: readonly string[]): string {
  return `"${name}":{"version":"1.0.0","url":"${url}","sha256":"${sha256}","mirrors":${JSON.stringify(mirrors)}}`;
}

// CMake wraps long message() lines, so a URL can be split across lines. Collapse the whitespace before matching.
function flat(output: string): string {
  return output.replace(/\s+/gu, " ");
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

  test("falls back to a mirror when the primary URL fails", async () => {
    const missing = `${payloadUrl}.missing`;
    const result = await configure("mirror-used", lockFile(entryWithMirrors("probe", missing, payloadSha, [payloadUrl])), "probe");
    const match = /probe source dir: (.+)/u.exec(result.output);

    expect(result.code).toBe(0);
    expect(flat(result.output)).toContain(`download failed from ${missing}`);
    expect(result.output).toContain(`downloaded from ${payloadUrl}`);
    expect(existsSync(join(match?.[1]?.trim() ?? "", "payload.txt"))).toBe(true);
  });

  test("uses the primary URL and never tries a mirror when the primary works", async () => {
    const result = await configure("primary-only", lockFile(entryWithMirrors("probe", payloadUrl, payloadSha, ["file:///never-tried/probe.tar.gz"])), "probe");

    expect(result.code).toBe(0);
    expect(result.output).toContain(`downloaded from ${payloadUrl}`);
    expect(result.output).not.toContain("never-tried");
  });

  test("names every URL and its reason when all of them fail", async () => {
    const first = `${payloadUrl}.first-missing`;
    const second = `${payloadUrl}.second-missing`;
    const result = await configure("all-fail", lockFile(entryWithMirrors("probe", first, payloadSha, [second])), "probe");

    expect(result.code).not.toBe(0);
    expect(result.output).toContain("download of 'probe' failed from every URL in the lock file");
    expect(result.output).toContain(`${first}: `);
    expect(result.output).toContain(`${second}: `);
    expect(result.output.indexOf(first)).toBeLessThan(result.output.indexOf(second));
  });

  test("refuses a mirror that serves a file with the wrong hash", async () => {
    const wrongDirectory = join(workspace, "mirror-wrong");
    const wrongUrl = `file:///${join(wrongDirectory, "probe-1.0.0.tar.gz").replaceAll("\\", "/")}`;
    mkdirSync(wrongDirectory, { recursive: true });
    writeFileSync(join(wrongDirectory, "probe-1.0.0.tar.gz"), "not the pinned archive");
    const result = await configure("mirror-wrong", lockFile(entryWithMirrors("probe", `${payloadUrl}.missing`, payloadSha, [wrongUrl, payloadUrl])), "probe");

    expect(result.code).not.toBe(0);
    expect(result.output).toContain("SHA-256 mismatch for 'probe'");
    expect(flat(result.output)).toContain(`from ${wrongUrl}`);
    expect(result.output).toContain(`expected ${payloadSha}`);
    expect(result.output).not.toContain(`downloaded from ${payloadUrl}`);
    expect(result.output).not.toContain("probe source dir:");
  });

  test("does not fall through to a mirror when the primary file has the wrong hash", async () => {
    const wrongDirectory = join(workspace, "primary-wrong");
    const wrongUrl = `file:///${join(wrongDirectory, "probe-1.0.0.tar.gz").replaceAll("\\", "/")}`;
    mkdirSync(wrongDirectory, { recursive: true });
    writeFileSync(join(wrongDirectory, "probe-1.0.0.tar.gz"), "not the pinned archive");
    const result = await configure("primary-wrong", lockFile(entryWithMirrors("probe", wrongUrl, payloadSha, [payloadUrl])), "probe");

    expect(result.code).not.toBe(0);
    expect(result.output).toContain("SHA-256 mismatch for 'probe'");
    expect(result.output).not.toContain("downloaded from");
  });

  test("rejects a mirrors value that is not an array", async () => {
    const entry = `"probe":{"version":"1.0.0","url":"${payloadUrl}","sha256":"${payloadSha}","mirrors":"https://example.invalid/probe.tar.gz"}`;
    const result = await configure("mirrors-not-array", lockFile(entry), "probe");

    expect(result.code).not.toBe(0);
    expect(result.output).toContain("'probe' has 'mirrors' that is not an array");
  });

  test("rejects a mirror that is not an https or file URL", async () => {
    const result = await configure("mirror-scheme", lockFile(entryWithMirrors("probe", payloadUrl, payloadSha, ["ftp://example.invalid/probe.tar.gz"])), "probe");

    expect(result.code).not.toBe(0);
    expect(flat(result.output)).toContain("has a mirror that is not an https:// or file:// URL: ftp://example.invalid/probe.tar.gz");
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
