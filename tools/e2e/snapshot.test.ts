/**
 * End-to-end test of the V8 startup images (D-46): the heap snapshot of the shared runtime script and
 * its code cache. Every case runs the real executables: scx-js-snapshot builds or refuses an image,
 * scx-js-run restores it and reports what became of it, and the three Solid examples draw with each
 * image and with none. The failure list is in engine/js-v8/include/scx/js_v8/snapshot.h; each case
 * is titled with its name in brackets, and failure-list.test.ts checks that every name has a case.
 *
 * Image files are damaged here the way a real failure would: a changed header field, or a changed
 * payload with the checksum written again (snapshot-file.ts).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ensureDirectory, runExecutable } from "./examples.ts";
import { BACKENDS, binary, runJs, stepOf, summaryOf } from "./js.ts";
import { HEADER_BYTES, flipByte, readHeader, withAbi, withBuildId, withPayloadChanged } from "./snapshot-file.ts";

import type { Run } from "./examples.ts";
import type { JsLine, JsRun } from "./js.ts";

const TIMEOUT_MS = 120_000;
const ARTIFACT_DIR = join("artifacts", "e2e", "snapshot");
const FIXTURES = join("tools", "e2e", "fixtures", "snapshot");
const V8 = BACKENDS.find((backend) => backend.name === "v8");
const BUNDLES = join("build", V8?.preset ?? "none", "bundles");
const RUNTIME = join(BUNDLES, "scx-solid-runtime.js");
const SNAPSHOT = join(BUNDLES, "scx-solid-runtime.snapshot");
const CODE_CACHE = join(BUNDLES, "scx-solid-runtime.codecache");
/** What a context holds after the runtime script, before the host installs anything but its own globals. */

const PROBE_CODE = "[typeof __scx_solid, typeof scxLaunch, typeof __scx_frame, typeof __scx_host, typeof console.log, typeof queueMicrotask].join()";
const EXPECTED_GLOBALS = "object,undefined,undefined,object,function,function";

// JavaScriptCore has no startup image, and Windows has only V8: on a machine with no V8 build the file is skipped.
const describeV8 = V8 === undefined ? describe.skip : describe;

mkdirSync(ARTIFACT_DIR, { recursive: true });

afterAll(() => {
  console.log(`snapshot cases: ${ARTIFACT_DIR}`);
});

type Started = { readonly run: JsRun; readonly layer: JsLine; readonly code: string; readonly tree: string };

/** scx-js-run with the runtime script loaded from an image (or none), and what the probe code says afterwards. */
async function startWith(name: string, file: string, script = RUNTIME, mode: "snapshot" | "code-cache" = "snapshot"): Promise<Started> {
  const run = await runJs(ARTIFACT_DIR, name, ["--runtime-script", script, "--startup", mode, "--startup-file", file, "--tree", join(ARTIFACT_DIR, `${name}.tree.json`), "--code", PROBE_CODE], V8);

  return { run, layer: stepOf(run, "runtime-script"), code: stepOf(run, "code").value ?? "", tree: summaryOf(run).treeHash ?? "" };
}

/** Every refused image must still leave a working runtime: the same globals, the same tree, one warning. */
function expectFallback(started: Started, reason: RegExp): void {
  expect(started.layer.used).toBe(false);
  expect(started.layer.missing).toBe(false);
  expect(started.layer.reason).toMatch(reason);
  expect(started.run.stderr).toContain('"type":"warning"');
  expect(started.run.stderr).toContain("startup_image_refused");
  expect(started.code).toBe(EXPECTED_GLOBALS);
}

async function tool(args: readonly string[]): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  const child = Bun.spawn([binary("scx-js-snapshot", V8), ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  return { code, stdout, stderr };
}

function good(path = SNAPSHOT): Uint8Array {
  return new Uint8Array(readFileSync(path));
}

function put(name: string, bytes: Uint8Array): string {
  const path = join(ARTIFACT_DIR, name);

  writeFileSync(path, bytes);

  return path;
}

describeV8("the startup image of the runtime script", () => {
  test("the build made the images and they start a runtime without the script being evaluated", async () => {
    expect(existsSync(SNAPSHOT) && existsSync(CODE_CACHE) && existsSync(RUNTIME)).toBe(true);
    const restored = await startWith("restored", SNAPSHOT);
    const plain = await runJs(ARTIFACT_DIR, "plain", ["--runtime-script", RUNTIME, "--startup", "snapshot", "--startup-file", join(ARTIFACT_DIR, "no-such-file"), "--code", PROBE_CODE], V8);

    expect(restored.layer.used).toBe(true);
    expect(restored.run.stderr).toBe("");
    expect(restored.code).toBe(EXPECTED_GLOBALS);
    expect(stepOf(plain, "runtime-script").used).toBe(false);
    expect(summaryOf(plain).treeHash).toBe(restored.tree);
    expect(readHeader(good()).format).toBe(1);
  }, TIMEOUT_MS);

  test("[blob-other-build] a blob from another V8 version is refused before V8 sees it", async () => {
    const other = put("other-build.snapshot", withBuildId(good(), "15.9.0.1 win-x64 pc"));
    const started = await startWith("other-build", other);

    expectFallback(started, /made by another build \(15\.9\.0\.1 win-x64 pc\)/u);
    expect(started.layer.reason).toContain(readHeader(good()).buildId);
  }, TIMEOUT_MS);

  test("[external-reference-abi] a blob made with another external reference table is refused", async () => {
    const other = put("other-abi.snapshot", withAbi(good(), readHeader(good()).abi + 1));

    expectFallback(await startWith("other-abi", other), /external reference table/u);
  }, TIMEOUT_MS);

  test("[unregistered-reference] a host function that is not in the table aborts the tool and leaves no blob", async () => {
    const out = join(ARTIFACT_DIR, "unregistered.snapshot");

    writeFileSync(out, "the blob that was here before");
    const result = await tool(["snapshot", "--script", RUNTIME, "--out", out, "--probe", "unregistered-reference"]);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("Unknown external reference");
    expect(readFileSync(out, "utf8")).toBe("the blob that was here before");
    expect(existsSync(`${out}.tmp`)).toBe(false);
  }, TIMEOUT_MS);

  test("[native-buffer-copied] V8 copies an ArrayBuffer over native memory into the blob, so it stops aliasing", async () => {
    const out = join(ARTIFACT_DIR, "native-buffer.snapshot");
    const result = await tool(["snapshot", "--script", RUNTIME, "--out", out, "--probe", "native-buffer"]);

    expect(result.code).toBe(0);
    // SAFETY: scx-js-snapshot prints one JSON object (engine/js-v8/tool/snapshot_main.cc).
    const report = JSON.parse(result.stdout) as { probe_copied: boolean; probe_aliased: boolean };

    expect(report.probe_copied).toBe(true);
    expect(report.probe_aliased).toBe(false);
  }, TIMEOUT_MS);

  describe("[host-global-in-snapshot] a runtime script that needs the host or leaves its globals behind", () => {
    const cases = [
      { fixture: "touches-host.js", message: /__scx_host is not defined/u },
      { fixture: "leaves-app-global.js", message: /host-owned global scxApp/u },
      { fixture: "leaves-launch.js", message: /host-owned global scxLaunch/u },
    ] as const;

    for (const entry of cases) {
      test(`[host-global-in-snapshot] ${entry.fixture}: no blob is written`, async () => {
        const out = join(ARTIFACT_DIR, `${entry.fixture}.snapshot`);

        rmSync(out, { force: true });
        const result = await tool(["snapshot", "--script", join(FIXTURES, entry.fixture), "--out", out]);

        expect(result.code).toBe(1);
        expect(result.stderr).toContain(entry.fixture);
        expect(result.stderr).toMatch(entry.message);
        expect(existsSync(out)).toBe(false);
      }, TIMEOUT_MS);
    }
  });

  test("[globals-rebuilt] launch options, buffers, the frame hook and console come from the host, restored or not (the app scenes below prove the launch options differ per launch)", async () => {
    const restored = await startWith("globals-restored", SNAPSHOT);
    const plain = await startWith("globals-plain", join(ARTIFACT_DIR, "no-such-file"));

    expect(restored.layer.used).toBe(true);
    expect(restored.code).toBe(EXPECTED_GLOBALS);
    expect(plain.code).toBe(EXPECTED_GLOBALS);
  }, TIMEOUT_MS);

  test("[stale-blob] a blob made from another runtime script is refused and the new script runs", async () => {
    const changed = join(ARTIFACT_DIR, "changed-runtime.js");

    writeFileSync(changed, `${readFileSync(RUNTIME, "utf8")}\n;globalThis.__marker = 42;`);
    const started = await startWith("stale", SNAPSHOT, changed);
    const marker = await runJs(ARTIFACT_DIR, "stale-marker", ["--runtime-script", changed, "--startup", "snapshot", "--startup-file", SNAPSHOT, "--code", "typeof __marker"], V8);

    expectFallback(started, /script changed/u);
    expect(stepOf(marker, "code").value).toBe("number");
  }, TIMEOUT_MS);

  test("[blob-missing] a missing blob is not an error and not a warning", async () => {
    const started = await startWith("missing", join(ARTIFACT_DIR, "never-built.snapshot"));

    expect(started.layer.used).toBe(false);
    expect(started.layer.missing).toBe(true);
    expect(started.run.stderr).toBe("");
    expect(started.code).toBe(EXPECTED_GLOBALS);
  }, TIMEOUT_MS);

  describe("[blob-corrupt] damaged files", () => {
    const original = good();

    const damage: readonly (readonly [string, () => Uint8Array, RegExp])[] = [
      ["empty", () => new Uint8Array(0), /shorter than its/u],
      ["garbage", () => new TextEncoder().encode("this is not a snapshot, not even close, and it is long enough to pass a size check"), /shorter than its|magic/u],
      ["header only", () => original.slice(0, HEADER_BYTES), /payload is 0 bytes/u],
      ["truncated", () => original.slice(0, Math.floor(original.length / 2)), /payload is .* bytes/u],
      [
        "one flipped byte in the payload",
        () => {
          const copy = Uint8Array.from(original);

          flipByte(copy, HEADER_BYTES + Math.floor((copy.length - HEADER_BYTES) / 2), 0xff);

          return copy;
        },
        /checksum/u,
      ],
      [
        "padded",
        () => {
          const copy = new Uint8Array(original.length + 16);

          copy.set(original);

          return copy;
        },
        /payload is .* bytes/u,
      ],
    ];

    const baseline = startWith("corrupt-baseline", join(ARTIFACT_DIR, "no-such-file"));

    for (const [name, make, reason] of damage) {
      test(`[blob-corrupt] ${name}`, async () => {
        const started = await startWith(`corrupt-${name.replaceAll(" ", "-")}`, put(`corrupt-${name.replaceAll(" ", "-")}.snapshot`, make()));

        expectFallback(started, reason);
        expect(started.tree).toBe((await baseline).tree);
      }, TIMEOUT_MS);
    }
  });

  test("[blob-v8-rejects] a payload V8 itself refuses (its checksum rewritten to match) falls back", async () => {
    const broken = put("v8-refuses.snapshot", withPayloadChanged(good(), (payload) => payload.fill(0, 0, 64)));

    expectFallback(await startWith("v8-refuses", broken), /V8 refused the snapshot payload/u);
  }, TIMEOUT_MS);

  describe("the code cache", () => {
    test("[code-cache-stale] a cache made for a script of the same length is refused (V8 alone would accept it)", async () => {
      const source = readFileSync(RUNTIME, "utf8");
      const first = join(ARTIFACT_DIR, "cache-a.js");
      const second = join(ARTIFACT_DIR, "cache-b.js");
      const cache = join(ARTIFACT_DIR, "cache-a.codecache");

      writeFileSync(first, `${source}\n//a`);
      writeFileSync(second, `${source}\n//b`);
      const built = await tool(["code-cache", "--script", first, "--out", cache]);
      const same = await startWith("cache-same", cache, first, "code-cache");
      const other = await startWith("cache-other", cache, second, "code-cache");

      expect(built.code).toBe(0);
      expect(same.layer.used).toBe(true);
      expect(same.code).toBe(EXPECTED_GLOBALS);
      expectFallback(other, /script changed/u);
    }, TIMEOUT_MS);

    test("[code-cache-corrupt] a damaged cache is refused with a warning and the script is compiled from source", async () => {
      const cache = good(CODE_CACHE);

      const flipped = put("cache-flipped.codecache", withPayloadChanged(cache, (payload) => {
        for (let at = 0; at < payload.length; at += 97) flipByte(payload, at, 0xa5);
      }));

      const truncated = put("cache-truncated.codecache", cache.slice(0, Math.floor(cache.length / 2)));
      const refused = await startWith("cache-flipped", flipped, RUNTIME, "code-cache");
      const cut = await startWith("cache-truncated", truncated, RUNTIME, "code-cache");

      expectFallback(refused, /V8 refused the code cache/u);
      expectFallback(cut, /payload is .* bytes/u);
    }, TIMEOUT_MS);
  });
});

type App = { readonly name: string; readonly executable: string; readonly args: readonly string[] };

const APPS: readonly App[] = [
  { name: "rune-hello-solid-off", executable: "scx-rune-hello-solid", args: ["--scene", "off"] },
  { name: "rune-hello-solid-on", executable: "scx-rune-hello-solid", args: ["--scene", "on", "--after-snap", "AFTER_PNG", "--after-tree", "AFTER_TREE"] },
  { name: "hello-solid", executable: "scx-hello-solid", args: ["--size", "640x400", "--after-snap", "AFTER_PNG", "--after-tree", "AFTER_TREE"] },
  { name: "stress-daw", executable: "scx-stress-daw", args: ["--headless", "--meters", "signals", "--at-frame", "3"] },
];

const MODES = ["snapshot", "code-cache", "none"] as const;
const EXPECTED_HOW = { snapshot: "snapshot: used", "code-cache": "code-cache: used", none: "none" } as const;

type Mode = (typeof MODES)[number];

type Shot = { readonly run: Run; readonly how: string; readonly png: Buffer; readonly tree: string; readonly after: string };

function startupHow(run: Run): string {
  const line = run.stderr.split(/\r?\n/u).find((text) => text.startsWith('{"type":"js_startup"'));

  // SAFETY: load_runtime_layer prints exactly this shape when SCX_TRACE_STARTUP=1 (engine/js/src/runtime_layer.cc).
  return line === undefined ? "no js_startup line" : (JSON.parse(line) as { how: string }).how;
}

function readIfThere(path: string | undefined): string {
  return path !== undefined && existsSync(path) ? readFileSync(path, "utf8") : "";
}

async function draw(app: App, mode: Mode, round = 1): Promise<Shot> {
  const stem = join(ARTIFACT_DIR, `${app.name}-${mode}-${round}`);
  const afterPng = `${stem}-after.png`;
  const afterTree = `${stem}-after.tree.json`;
  const args = app.args.map((arg) => (arg === "AFTER_PNG" ? afterPng : arg === "AFTER_TREE" ? afterTree : arg));
  const run = await runExecutable(app.executable, [...args, "--snap", `${stem}.png`, "--tree", `${stem}.tree.json`], { SCX_JS_STARTUP: mode, SCX_TRACE_STARTUP: "1" }, 90_000, V8);

  return { run, how: startupHow(run), png: readFileSync(`${stem}.png`), tree: readFileSync(`${stem}.tree.json`, "utf8"), after: readIfThere(afterTree) };
}

/** A launch that drew without a JS error or a startup warning, whatever image it started from. */
function expectCleanLaunch(shot: Shot, mode: Mode): void {
  expect(shot.run.code, shot.run.stderr).toBe(0);
  expect(shot.run.stderr).not.toContain('"type":"error"');
  expect(shot.run.stderr).not.toContain('"type":"warning"');
  expect(shot.how).toBe(EXPECTED_HOW[mode]);
}

function expectSameDrawing(actual: Shot, wanted: Shot): void {
  expect(actual.tree).toBe(wanted.tree);
  expect(actual.after).toBe(wanted.after);
  expect(actual.png.equals(wanted.png)).toBe(true);
}

describeV8("every Solid example draws the same with each startup image and with none", () => {
  ensureDirectory(ARTIFACT_DIR);

  for (const app of APPS) {
    test(`[startup-parity] ${app.name}: snapshot, code cache and plain evaluation give the same tree and pixels`, async () => {
      const [snapshot, cache, plain] = await Promise.all(MODES.map((mode) => draw(app, mode)));

      if (snapshot === undefined || cache === undefined || plain === undefined) throw new Error("a launch gave no result");
      expectCleanLaunch(snapshot, "snapshot");
      expectCleanLaunch(cache, "code-cache");
      expectCleanLaunch(plain, "none");
      expectSameDrawing(snapshot, plain);
      expectSameDrawing(cache, plain);
    }, TIMEOUT_MS);

    test(`[startup-parity] ${app.name}: a second launch from the same blob does not see the first one's state`, async () => {
      const first = await draw(app, "snapshot", 1);
      const second = await draw(app, "snapshot", 2);

      expectCleanLaunch(second, "snapshot");
      expectSameDrawing(second, first);
    }, TIMEOUT_MS);
  }

  test("[startup-parity] the launch options reach the app after a restore: the off and on scenes differ", async () => {
    const [offApp, onApp] = APPS;

    if (offApp === undefined || onApp === undefined) throw new Error("the scenes are missing");
    const off = await draw(offApp, "snapshot");
    const on = await draw(onApp, "snapshot");

    expect(off.tree).not.toBe(on.tree);
    expect(off.png.equals(on.png)).toBe(false);
  }, TIMEOUT_MS);
});
