import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { buildProbe, configureProbe, packArchive, REAL_LOCK, sourceDirectory, writeProbe } from "./deps-probe.ts";

import type { Archive, Extra, Result } from "./deps-probe.ts";

// End to end: a dependency that carries a patch, through a real configure of a throwaway project. The rows are the table
// "Carrying a patch" of README.md, written before the code; each case has the name of its row. The archives are small and local.

const ROOT = resolve(import.meta.dir, "..", "..");
const TIMEOUT_MS = 120_000;

const BEFORE = "one\ntwo\nthree\nfour\nfive\n";
const AFTER = "one\ntwo\n3\nfour\nfive\n";
const EDITED = "one\ntwo\nIII\nfour\nfive\n";

/** The second release: the patch applies to it, and it differs from the first on another line. */
const NEXT_BEFORE = "one\ntwo\nthree\nfour\nfive\nsix\n";

function patchTo(line: string): string {
  return `A line for people, before the diff.\n\ndiff --git a/lib/code.txt b/lib/code.txt\n--- a/lib/code.txt\n+++ b/lib/code.txt\n@@ -1,5 +1,5 @@\n one\n two\n-three\n+${line}\n four\n five\n`;
}

const PATCH = patchTo("3");

let workspace = "";
let first: Archive;
let second: Archive;
let rewritten: Archive;

type Entry = { readonly archive?: Archive; readonly version?: string; readonly sha256?: string; readonly patch?: string | number | readonly string[] };

type Project = {
  readonly directory: string;
  lock(entry: Entry): void;
  patch(text: string): void;
  configure(extra?: Extra): Promise<Result>;
  build(): Promise<Result>;
};

/** A project of its own per case: a lock file, and a patch next to it as the repository has one. */
function project(name: string): Project {
  const directory = join(workspace, name);

  mkdirSync(join(directory, "patches"), { recursive: true });

  const made: Project = {
    directory,
    lock: ({ archive = first, version = "1.0.0", sha256 = archive.sha256, patch }) =>
      writeFileSync(join(directory, "deps.lock.json"), JSON.stringify({ schema: 1, dependencies: { probe: { version, url: archive.url, sha256, patch } } })),
    patch: (text) => writeFileSync(join(directory, "patches", "probe.patch"), text),
    configure: (extra) => configureProbe(directory, extra),
    build: () => buildProbe(directory),
  };

  made.patch(PATCH);
  made.lock({ patch: "patches/probe.patch" });
  writeProbe(directory, "probe", join(directory, "deps.lock.json"));

  return made;
}

function code(result: Result): string {
  expect(result.output).toContain("probe source dir:");
  expect(result.code).toBe(0);

  return readFileSync(join(sourceDirectory(result), "lib", "code.txt"), "utf8");
}

/** CMake wraps the lines of a message, inside a path too. */
function flat(output: string): string {
  return output.replace(/\s+/gu, "");
}

function expectFailure(result: Result, ...texts: readonly string[]): void {
  expect(result.code).not.toBe(0);
  expect(result.output).not.toContain("probe source dir:");

  for (const text of texts) expect(flat(result.output)).toContain(flat(text));
}

/** The folders of patched sources a build folder holds, complete or not. */
function patchedFolders(directory: string): readonly string[] {
  const deps = join(directory, "build", "_deps");

  return existsSync(deps) ? readdirSync(deps).filter((name) => name.includes("-patched-")).map((name) => join(deps, name)) : [];
}

/** A program that answers every call with success and does nothing. */
function idleGit(directory: string): string {
  const path = join(directory, process.platform === "win32" ? "git.cmd" : "git");

  writeFileSync(path, process.platform === "win32" ? "@exit /b 0\r\n" : "#!/bin/sh\nexit 0\n");
  chmodSync(path, 0o755);

  return path.replaceAll("\\", "/");
}

beforeAll(async () => {
  workspace = mkdtempSync(join(tmpdir(), "scx-patch-"));
  first = await packArchive(workspace, "probe-1.0.0", { "lib/code.txt": BEFORE, "lib/other.txt": "other\n" });
  second = await packArchive(workspace, "probe-1.1.0", { "lib/code.txt": NEXT_BEFORE });
  rewritten = await packArchive(workspace, "probe-2.0.0", { "lib/code.txt": "nothing of the first release\n" });
});

afterAll(() => rmSync(workspace, { recursive: true, force: true }));

describe("a dependency with a patch", () => {
  test("[patch-rejected] a patch that does not apply names the dependency, the patch and what to do, every time", async () => {
    const probe = project("rejected");

    probe.lock({ archive: rewritten, version: "2.0.0", patch: "patches/probe.patch" });

    for (const _attempt of [1, 2]) {
      expectFailure(await probe.configure(), "patches/probe.patch does not apply to 'probe' 2.0.0", "lib/code.txt", "make the patch again", 'remove the entry\'s "patch"', "tools/build/README.md");
    }

    expect(patchedFolders(probe.directory).filter((folder) => existsSync(join(folder, "applied")))).toEqual([]);
  }, TIMEOUT_MS);

  test("[patch-once] configuring again leaves the patched source as it was", async () => {
    const probe = project("once");
    const start = await probe.configure();

    expect(code(start)).toBe(AFTER);
    expect(start.output).toContain("patched with");
    expect(readFileSync(join(sourceDirectory(start), "lib", "other.txt"), "utf8")).toBe("other\n");
    const again = await probe.configure();

    expect(code(again)).toBe(AFTER);
    expect(again.output).not.toContain("patched with");
  }, TIMEOUT_MS);

  test("[patch-interrupted] a source without its marker is made again from the archive", async () => {
    const probe = project("interrupted");
    const source = sourceDirectory(await probe.configure());

    for (const left of [BEFORE, AFTER, "one\ntw"]) {
      for (const folder of patchedFolders(probe.directory)) rmSync(join(folder, "applied"));
      writeFileSync(join(source, "lib", "code.txt"), left);
      rmSync(join(source, "lib", "other.txt"));
      const again = await probe.configure();

      expect(code(again)).toBe(AFTER);
      expect(existsSync(join(sourceDirectory(again), "lib", "other.txt"))).toBe(true);
    }
  }, TIMEOUT_MS);

  test("[patch-added-later] a build folder from before the patch gets it from a build alone", async () => {
    const probe = project("added-later");

    probe.lock({});
    expect(code(await probe.configure())).toBe(BEFORE);
    probe.lock({ patch: "patches/probe.patch" });
    expect(code(await probe.build())).toBe(AFTER);
  }, TIMEOUT_MS);

  test("[patch-edited] a changed patch is used by a build alone, on a clean source", async () => {
    const probe = project("edited");

    expect(code(await probe.configure())).toBe(AFTER);
    probe.patch(patchTo("III"));
    expect(code(await probe.build())).toBe(EDITED);
  }, TIMEOUT_MS);

  test("[patch-new-archive] a new release is patched from its own archive", async () => {
    const probe = project("new-archive");

    expect(code(await probe.configure())).toBe(AFTER);
    probe.lock({ archive: second, version: "1.1.0", patch: "patches/probe.patch" });
    expect(code(await probe.configure())).toBe(`${AFTER}six\n`);
  }, TIMEOUT_MS);

  test("[patch-dropped] an entry that no longer names a patch gets the archive's source", async () => {
    const probe = project("dropped");

    expect(code(await probe.configure())).toBe(AFTER);
    probe.lock({});
    expect(code(await probe.build())).toBe(BEFORE);
  }, TIMEOUT_MS);

  test("[patch-crlf] a patch with CRLF is refused, and git checks patches out with LF", async () => {
    const probe = project("crlf");

    probe.patch(PATCH.replaceAll("\n", "\r\n"));
    expectFailure(await probe.configure(), "patches/probe.patch", "'probe' has CRLF line endings", "Save it with LF");
    const attributes = Bun.spawnSync(["git", "check-attr", "eol", "third_party/patches/any.patch"], { cwd: ROOT }).stdout.toString();

    expect(attributes.trim()).toEndWith("eol: lf");
  }, TIMEOUT_MS);

  test("[patch-git-settings] the user's git settings do not change what is written", async () => {
    const probe = project("git-settings");
    const settings = join(probe.directory, "gitconfig");

    writeFileSync(settings, "[core]\n\tautocrlf = true\n\teol = crlf\n[apply]\n\twhitespace = error-all\n");
    expect(code(await probe.configure({ env: { GIT_CONFIG_GLOBAL: settings, GIT_CONFIG_SYSTEM: settings } }))).toBe(AFTER);
  }, TIMEOUT_MS);

  test("[patch-inside-repository] a build folder that a repository ignores is patched, also under the caller's GIT_DIR", async () => {
    for (const [name, withDirectory] of [["repository", false], ["repository-git-dir", true]] as const) {
      const probe = project(name);

      expect(Bun.spawnSync(["git", "init", "--quiet", probe.directory]).exitCode).toBe(0);
      writeFileSync(join(probe.directory, ".gitignore"), "/build/\n");
      const env: Readonly<Record<string, string>> = withDirectory ? { GIT_DIR: join(probe.directory, ".git"), GIT_WORK_TREE: probe.directory } : {};

      expect(code(await probe.configure({ env }))).toBe(AFTER);
    }
  }, TIMEOUT_MS);

  test("[patch-changed-nothing] a git that reports success and changes nothing fails the configure", async () => {
    const probe = project("changed-nothing");

    expectFailure(await probe.configure({ args: [`-DGIT_EXECUTABLE=${idleGit(probe.directory)}`] }), "applies to 'probe' 1.0.0, but a file did not change: lib/code.txt");
    probe.patch("no diff in here\n");
    expectFailure(await probe.configure(), "of 'probe' names no file");
  }, TIMEOUT_MS);

  test("[patch-no-git] only a dependency with a patch needs git", async () => {
    const probe = project("no-git");
    const args = ["-DCMAKE_DISABLE_FIND_PACKAGE_Git=ON"];

    expectFailure(await probe.configure({ args }), "'probe' carries the patch", "applying it needs git");
    probe.lock({});
    expect(code(await probe.configure({ args }))).toBe(BEFORE);
  }, TIMEOUT_MS);

  test("[patch-path] a path that is no file inside the repository is refused before any download", async () => {
    const probe = project("path");

    writeFileSync(join(workspace, "outside.patch"), PATCH);

    const cases: readonly (readonly [string | number | readonly string[], string])[] = [
      ["patches/missing.patch", "'patches/missing.patch', and there is no such file"],
      ["patches", "'patches', and there is no such file"],
      ["../outside.patch", "'../outside.patch', which is not a relative path inside"],
      [join(probe.directory, "patches", "probe.patch").replaceAll("\\", "/"), "which is not a relative path inside"],
      ["", "'patch' that is not the path of a file"],
      [7, "'patch' that is not the path of a file: '7'"],
      [["patches/probe.patch"], "'patch' that is not the path of a file"],
    ];

    for (const [patch, message] of cases) {
      probe.lock({ patch });
      expectFailure(await probe.configure(), "'probe'", message);
    }

    expect(existsSync(join(probe.directory, "build", "scx-downloads"))).toBe(false);
  }, TIMEOUT_MS);

  test("[patch-hash-checked] the archive's hash is checked before and after a patched source exists", async () => {
    const probe = project("hash");
    const wrong = "0".repeat(64);

    probe.lock({ sha256: wrong, patch: "patches/probe.patch" });
    expectFailure(await probe.configure(), "SHA-256 mismatch for 'probe'", `expected ${wrong}`);
    probe.lock({ patch: "patches/probe.patch" });
    expect(code(await probe.configure())).toBe(AFTER);
    writeFileSync(join(probe.directory, "build", "scx-downloads", "probe-1.0.0", "probe-1.0.0.tar.gz"), "another file");
    expectFailure(await probe.configure(), "SHA-256 mismatch for 'probe'");
  }, TIMEOUT_MS);

  test("[patch-old-cache] archives restored from an older commit's cache are patched with this commit's patch", async () => {
    const old = project("cache-old");
    const fresh = project("cache-fresh");

    expect(code(await old.configure())).toBe(AFTER);
    cpSync(join(old.directory, "build", "scx-downloads"), join(fresh.directory, "build", "scx-downloads"), { recursive: true });
    fresh.patch(patchTo("III"));
    const result = await fresh.configure();

    expect(code(result)).toBe(EDITED);
    expect(result.output).not.toContain("downloaded from");
  }, TIMEOUT_MS);

  test("[cache-holds-no-source] the workflows cache downloaded archives and emsdk, and no unpacked source", () => {
    const directories = [join(ROOT, ".github", "workflows"), join(ROOT, ".github", "actions", "setup-native")];
    const text = directories.flatMap((directory) => readdirSync(directory).filter((name) => name.endsWith(".yml")).map((name) => readFileSync(join(directory, name), "utf8"))).join("\n");
    const steps = text.split("uses: actions/cache").slice(1);
    const paths = steps.flatMap((step) => (/\n\s+path:([\s\S]*?)\n\s+key:/u.exec(step)?.[1] ?? "unread").split("\n").map((line) => line.replace(/^\s*\|?\s*/u, "")).filter((line) => line !== ""));

    expect(steps.length).toBeGreaterThan(0);
    expect(paths.length).toBeGreaterThanOrEqual(steps.length);
    expect(paths.filter((path) => !/^build\/(\$\{\{[^}]+\}\}|[\w-]+)\/scx-downloads$/u.test(path) && path !== "build/emsdk")).toEqual([]);
  });

  test("the real lock file's yoga entry downloads, verifies and carries its patch", async () => {
    const directory = join(workspace, "real-yoga");

    writeProbe(directory, "yoga", REAL_LOCK);
    const result = await configureProbe(directory);

    expect(result.code).toBe(0);
    const source = readFileSync(join(sourceDirectory(result), "yoga", "algorithm", "Cache.cpp"), "utf8");

    expect(source).toContain("yoga::exactEquals(");
    expect(source).not.toContain("inexactEquals(");
    expect(source).not.toContain("\r");
  }, TIMEOUT_MS);
});
