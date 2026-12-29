/**
 * Phase 2 M6: `scx dev` and `scx bundle` (D-61: reload on save is a full reload into the same window and GPU device, a failed reload
 * keeps the previous app running, JS app state is lost, the watchdog is on with --dev).
 *
 * Ways it can go wrong, and the check for each. Written before the code (D-18). Rows 1 to 11 are plans/phase-2-design.md section 5, M6;
 * rows 12 to 22 are what reading Rune's dev loop (crates/rune-cli/src/dev/restart.rs, watch.rs) and our own code added. The case
 * name in brackets is the test's name.
 *
 *  1. The host reads a half-written bundle. The CLI writes by temp file and rename. A test rewrites the bundle 200 times in a loop
 *     while the host runs: every reload evaluates, no syntax error is reported, the last write is what is on screen. [rapid-rewrites]
 *  2. One save triggers two reloads, or an editor's rename-on-save breaks the watch. The test saves by write and by rename (write a
 *     temp file next to the source and move it over, as editors do): one reload per save in the trace. [one-reload-per-save]
 *  3. The saved file does not compile. The CLI prints the Babel or Bun error once, the host keeps the last app running (no reload
 *     line), and the next good save reloads. [compile-error]
 *  4. The new bundle throws at load. On a reload the previous app stays on screen and running (D-61: a reload that fails keeps the
 *     previous app, Rune's HotViewSlot swaps only after the new table loaded), with one report; the design's table says "the window
 *     stays open and empty", which is the first load of a bundle that throws (nothing earlier to keep). Both: one report, the window
 *     stays open, the next save recovers. [throw-at-load]
 *  5. Each reload leaks the old runtime, document or glyph data. 50 reloads of hello: the private working set (Windows) and, on the
 *     Mac, the physical footprint minus graphics-owned memory (vmmap --summary at reloads 5 and 50, one snapshot each) after reload
 *     50 are within 5 MB of after reload 5. The raw footprint alone flips by about 7.3 MB at random reloads with no leak, because
 *     the "owned unmapped (graphics)" region changes how its dirty pages are counted. The footprint series and the vmmap text are
 *     the artifact. [memory-50-reloads]
 *  6. Old timers or old event records fire into the new runtime. A fixture arms a 100 ms interval and is reloaded into a version
 *     with none: no call after the reload. A pointer press held across a reload gives the new app no event. [old-timers-silent]
 *  7. The old script loops forever, so the main thread never checks for the new bundle. With the watchdog (--dev) the loop ends in
 *     one report and the next save reloads. A bundle that loops at load ends the same way and the old app stays. [watchdog-recovers]
 *  8. A reload costs a GPU restart. The trace shows no adapter or device mark after the first, and the adapter line is printed once;
 *     the reload time (the CLI's rename to the first presented frame of the new app) is reported, median of 20. [one-device]
 *  9. The dev checks cost something in a shipped app. Without --dev the handler has no deadline and no thread starts: the idle-CPU
 *     check of D-40 still reads 0, and the dev-only flags are refused. Its frame count must not depend on when the OS delivers
 *     the expose of a window that appeared (tools/tear/README.md, timing rows C8). [no-dev-no-cost]
 * 10. The web page reloads into a stale cached module. The dev server sends Cache-Control: no-store and a generation endpoint; a test
 *     edits the label and reads the new text from the tree dump in Helium. [web-reload]
 * 11. The CLI leaves the host running after Ctrl+C, or the host outlives a crashed CLI. The test kills the CLI hard and checks the
 *     host exits (it watches its parent's process id from the same deadline); a graceful stop ends the host too. [cli-killed]
 *
 * Added by this milestone:
 * 12. The bundle file is missing or being replaced when the host looks (an editor that deletes and creates). The host keeps the app,
 *     prints nothing, and loads the file when it is back. [bundle-missing]
 * 13. Two saves of the same size within one clock tick: (size, mtime) alone would not change and the host would show the older
 *     one. The CLI gives every bundle write a strictly later modification time. 50 rewrites of equal length end on the last. [same-size-saves]
 * 14. A save that changes nothing (touch, or the editor writing the same bytes) rebuilds and reloads for nothing, and the app loses
 *     its state. The CLI compares the content of the inputs, as Rune's watcher does, and does nothing. [identical-save]
 * 15. The entry imports another file. An edit in the imported file must reload, and a file imported only after a failed build must be
 *     watched once the build works. The inputs come from Bun.build's metafile; after a failed build the last list stays. [imports-watched]
 * 16. The app was marked broken by a refused batch (D-61 Q5). The next save reloads into a fresh session that is not broken. [broken-recovers]
 * 17. Ids, the event buffer, the pointer router or the damage state of the old document leak into the new one (ids restart at the
 *     same values): the first frame after a reload is drawn whole and equals a fresh headless snapshot of the same bundle. [first-frame-whole]
 * 18. The handoff hook is not called, or is called with the wrong document. The probe hook (SCX_DEV_HANDOFF_PROBE=1) saves one entry
 *     per keyed node by path and restores the ones whose path exists in the new tree; the trace's handoff line says how many. The
 *     default hook passes nothing and the line says 0 and 0. [handoff-hook]
 * 19. A bundle path that does not exist, an entry that does not compile on the first build, or no host executable: the CLI prints
 *     one line and exits non-zero, and starts nothing. [cli-refuses]
 * 20. Temp files and processes are left behind: after the CLI ends, its temp directory is gone and no host process of the test is
 *     alive. [no-leftovers]
 * 21. `scx bundle` writes a different script than the examples' build. It must be byte-identical to packages/solid/bundle.ts --app
 *     of the same entry, and a missing entry or an unwritable output is one line and exit 2. [bundle-same]
 * 22. JavaScriptCore has no watchdog, so a bundle that loops forever hangs its host (D-44): row 7 is skipped on JSC builds with that
 *     reason; every other row runs on both engines.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildApp } from "../../packages/solid/bundle.ts";
import { SITE } from "../web/build.ts";
import { findBrowser, launch, openBlank, stop } from "../web/browser.ts";
import { CAN_POINT, CLI, CliRun, freshDirectory, HostRun, killStrays, labelApp, median, pidAlive, post, privateBytes, processReport, readTrace, readVmmap, ROOT, until } from "./dev-harness.ts";
import { comparePixels, ensureDirectory, idleCountProblems, idleRun, loadPng, runExecutable, TIME_GATED } from "./examples.ts";
import { BACKENDS, binary } from "./js.ts";

import type { Target } from "./dev-harness.ts";

const TIMEOUT_MS = 240_000;
const MEGABYTE = 1024 * 1024;

/** The targets of the rows that also run on a release build: the release preset next to each backend's, when it was built. */
function withRelease(targets: readonly Target[]): readonly Target[] {
  const release = targets.map((target): Target => ({ label: target.backend.preset.replace("debug", "release"), backend: { name: target.backend.name, preset: target.backend.preset.replace("debug", "release") } }));

  return [...targets, ...release.filter((target) => existsSync(binary("scx-app", target.backend)))];
}

const TARGETS: readonly Target[] = BACKENDS.map((backend) => ({ label: backend.preset, backend }));
const MEASURED: readonly Target[] = withRelease(TARGETS);
const WEB_BUILT = existsSync(join(SITE, "main.js")) && existsSync(join(SITE, "scx.wasm"));

function hasBrowser(): boolean {
  try {
    return existsSync(findBrowser().path);
  } catch {
    return false;
  }
}

function saveJson<Value>(path: string, value: Value): void {
  ensureDirectory(join(path, ".."));
  writeFileSync(path, JSON.stringify(value, null, 2));
}

afterAll(() => {
  console.log(processReport());
  expect(killStrays()).toEqual([]);
});

/** The bundle text of a label app, for the cases that write bundles themselves (what the CLI would have written). */
async function bundleText(target: Target, name: string, label: string): Promise<string> {
  const directory = freshDirectory(target, name);
  const entry = join(directory, "app.tsx");

  writeFileSync(entry, labelApp(label));

  return (await buildApp(entry, "app")).script.text();
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** How many times the CLI printed a failed build. */
function reportedBuilds(run: CliRun): number {
  return run.err.split("the build failed").length - 1;
}

async function runProgram(args: readonly string[], environment: Readonly<Record<string, string>> = {}): Promise<{ code: number; text: string }> {
  const child = Bun.spawn([process.execPath, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...environment } });
  const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);

  return { code, text: out + err };
}

describe.each(TARGETS.map((target) => [target.label, target] as const))("scx dev on %s", (_label, target) => {
  const v8 = target.backend.name === "v8";

  test("[rapid-rewrites] 200 bundle writes while the host runs: every reload evaluates and the last write is on screen", async () => {
    const text = await bundleText(target, "rapid-rewrites-src", "LABEL000");
    const run = await HostRun.start(target, "rapid-rewrites", text);

    try {
      await run.untilFirstFrame();

      for (let index = 1; index <= 200; index += 1) {
        // The labels differ in length, so a half-read file could not pass for a whole one.
        await run.sink.write(encode(text.replace("LABEL000", `LABEL${index}${"x".repeat(index % 9)}`)));
        await Bun.sleep(index % 4);
      }

      await run.untilShowing(`LABEL200${"x".repeat(200 % 9)}`);
      await Bun.sleep(400);

      expect(run.errorLines()).toEqual([]);
      expect(run.kept()).toBe(0);
      expect(run.reloads()).toBeGreaterThanOrEqual(1);
      expect(run.alive()).toBe(true);
      saveJson(join(run.directory, "result.json"), { writes: 200, reloads: run.reloads(), reports: run.errorLines().length });
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[one-reload-per-save] a save by write and a save by rename each reload once", async () => {
    const run = await CliRun.start(target, "one-reload-per-save", labelApp("S0"));

    try {
      await run.untilFirstFrame();

      for (let save = 1; save <= 6; save += 1) {
        const before = run.reloads();

        if (save % 2 === 1) run.saveWrite(labelApp(`S${save}`));
        else run.saveRename(labelApp(`S${save}`));

        await run.untilReloads(before + 1);
        await run.untilShowing(`S${save}`);
        // A second reload for the same save would come within a poll or two.
        await Bun.sleep(700);
        expect(run.reloads()).toBe(before + 1);
      }

      expect(run.kept()).toBe(0);
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[compile-error] the CLI reports it once, the app keeps running, and the next good save reloads", async () => {
    const run = await CliRun.start(target, "compile-error", labelApp("GOOD1"));

    try {
      await run.untilFirstFrame();
      run.saveWrite(labelApp("BAD").replace("</text>", "</tex"));
      await until("the CLI's report", () => (reportedBuilds(run) > 0 ? true : undefined));
      await Bun.sleep(1200);

      expect(reportedBuilds(run)).toBe(1);
      expect(run.err).toContain("Unexpected token");
      expect(run.reloadLines()).toEqual([]);
      expect(run.alive()).toBe(true);
      expect(run.showing("GOOD1")).toBe(true);

      run.saveWrite(labelApp("GOOD2"));
      await run.untilReloads(1);
      await run.untilShowing("GOOD2");
      expect(reportedBuilds(run)).toBe(1);
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[throw-at-load] a reload that throws keeps the old app; a first load that throws leaves the window open and empty; the next save recovers", async () => {
    const thrower = (label: string): string => labelApp(label, 'throw new Error("boom at load");');
    const reload = await CliRun.start(target, "throw-at-load-reload", labelApp("OLD"));

    try {
      await reload.untilFirstFrame();
      reload.saveWrite(thrower("NEW"));
      await until("the kept reload", () => (reload.kept() === 1 ? true : undefined));
      await Bun.sleep(500);

      expect(reload.errorLines().length).toBe(1);
      expect(reload.errorLines()[0]).toContain("boom at load");
      expect(reload.reloads()).toBe(0);
      expect(reload.alive()).toBe(true);
      expect(reload.showing("OLD")).toBe(true);

      reload.saveWrite(labelApp("FIXED"));
      await reload.untilReloads(1);
      await reload.untilShowing("FIXED");
      expect(reload.errorLines().length).toBe(1);
    } finally {
      await reload.stop();
    }

    const first = await CliRun.start(target, "throw-at-load-first", 'throw new Error("boom first");\n');

    try {
      await first.untilFirstFrame();
      await Bun.sleep(800);

      expect(first.alive()).toBe(true);
      expect(first.errorLines().length).toBe(1);
      expect(first.errorLines()[0]).toContain("boom first");

      first.saveWrite(labelApp("RECOVERED"));
      await first.untilReloads(1);
      await first.untilShowing("RECOVERED");
    } finally {
      await first.stop();
    }
  }, TIMEOUT_MS);

  test("[bundle-missing] a bundle that is gone for a while changes nothing, and the host loads it when it is back", async () => {
    const text = await bundleText(target, "bundle-missing-src", "BEFORE");
    const run = await HostRun.start(target, "bundle-missing", text);

    try {
      await run.untilFirstFrame();
      rmSync(run.sink.path);
      await Bun.sleep(800);

      expect(run.alive()).toBe(true);
      expect(run.errorLines()).toEqual([]);
      expect(run.reloadLines()).toEqual([]);

      await run.sink.write(encode(text.replace("BEFORE", "AFTER")));
      await run.untilShowing("AFTER");
      expect(run.reloads()).toBe(1);
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[same-size-saves] 50 rewrites of equal length end on the last one", async () => {
    const text = await bundleText(target, "same-size-saves-src", "L000");
    const run = await HostRun.start(target, "same-size-saves", text);

    try {
      await run.untilFirstFrame();

      for (let index = 1; index <= 50; index += 1) {
        await run.sink.write(encode(text.replace("L000", `L${String(index).padStart(3, "0")}`)));
      }

      await run.untilShowing("L050");
      expect(run.errorLines()).toEqual([]);
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[identical-save] a save that changes nothing does not reload", async () => {
    const source = labelApp("SAME");
    const run = await CliRun.start(target, "identical-save", source);

    try {
      await run.untilFirstFrame();
      const bundle = join(run.directory, "bundle", "app.js");
      const stamp = statSync(bundle).mtimeMs;
      const later = new Date(Date.now() + 5000);

      // The same bytes with a new time, then a comment the build drops: nothing in the script changes.
      run.saveWrite(source);
      utimesSync(run.entry, later, later);
      await Bun.sleep(1200);
      run.saveWrite(`// a note\n${source}`);
      await Bun.sleep(1500);

      expect(run.reloadLines()).toEqual([]);
      expect(statSync(bundle).mtimeMs).toBe(stamp);
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[imports-watched] an edit in an imported file reloads, and a file created after a failed build is watched", async () => {
    const entry = (name: string): string => labelApp("{LABEL}").replace('import { render } from "@scx/solid";', `import { render } from "@scx/solid";\nimport { LABEL } from "./${name}.ts";`);
    const run = await CliRun.start(target, "imports-watched", entry("label"), { files: { "label.ts": 'export const LABEL = "IMPORT1";\n' } });

    try {
      await run.untilFirstFrame();
      await run.untilShowing("IMPORT1");

      writeFileSync(join(run.directory, "src", "label.ts"), 'export const LABEL = "IMPORT2";\n');
      await run.untilReloads(1);
      await run.untilShowing("IMPORT2");

      // A save that imports a file that does not exist yet fails; creating the file is then the edit that matters.
      run.saveWrite(entry("later"));
      await until("the failed build", () => (reportedBuilds(run) > 0 ? true : undefined));
      writeFileSync(join(run.directory, "src", "later.ts"), 'export const LABEL = "IMPORT3";\n');
      await run.untilReloads(2);
      await run.untilShowing("IMPORT3");
      expect(reportedBuilds(run)).toBe(1);
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[broken-recovers] a batch the engine refuses marks the app broken with one report, and the next save reloads into a working app", async () => {
    const refused = labelApp(
      "BROKEN",
      `import { OpWriter, installedHost } from "@scx/solid";

setTimeout(() => {
  const host = installedHost();

  if (host === undefined) throw new Error("no host");
  const writer = new OpWriter(host);

  writer.insert(1, 0x00ffffff);
  writer.commit();
}, 300);`,
    );

    const run = await CliRun.start(target, "broken-recovers", refused);

    try {
      await run.untilFirstFrame();
      await until("the refused batch", () => (run.errorLines().length === 1 ? true : undefined));
      expect(run.errorLines()[0]).toContain('"kind":"rejected"');

      run.saveWrite(labelApp("WORKING", 'setTimeout(() => console.log("working-timer"), 200);'));
      await run.untilReloads(1);
      await run.untilShowing("WORKING");
      await until("the new app's timer", () => (run.consoleCount("working-timer") === 1 ? true : undefined));
      expect(run.errorLines().length).toBe(1);
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[old-timers-silent] a 100 ms interval of the old app is silent after the reload, and a press held across the reload gives the new app no event", async () => {
    const pressable = (version: string, tail: string): string => `import { render } from "@scx/solid";
import { Pressable } from "@scx/primitives";

render(() => (
  <Pressable key="btn" style={{ size: [300, 200], fill: "#cc3333" }} onPress={() => console.log("pressed:${version}")} />
));
${tail}
`;

    const title = "scx dev old timers";
    const run = await CliRun.start(target, "old-timers-silent", pressable("v1", 'setInterval(() => console.log("old-tick"), 100);'), { title });

    try {
      await run.untilFirstFrame();
      await until("the old app's ticks", () => (run.consoleCount("old-tick") >= 3 ? true : undefined));

      const scale = readTrace(run.trace).find((line) => line.type === "frame")?.scale ?? 1;
      const at = Math.round(50 * scale);

      if (CAN_POINT) await post(title, "down", at, at);
      run.saveWrite(pressable("v2", 'console.log("v2-loaded");'));
      await run.untilReloads(1);
      await until("the new app", () => (run.consoleCount("v2-loaded") === 1 ? true : undefined));
      const ticks = run.consoleCount("old-tick");

      if (CAN_POINT) await post(title, "up", at, at);
      await Bun.sleep(1000);

      expect(run.consoleCount("old-tick")).toBe(ticks);
      expect(run.consoleCount("pressed:v1")).toBe(0);
      expect(run.consoleCount("pressed:v2")).toBe(0);

      if (CAN_POINT) {
        await post(title, "down", at, at);
        await post(title, "up", at, at);
        await until("the new app's own press", () => (run.consoleCount("pressed:v2") === 1 ? true : undefined));
      }
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  // JavaScriptCore has no watchdog by design (D-44): a bundle that loops there hangs its host, so this row is skipped on JSC builds.
  test.skipIf(!v8)("[watchdog-recovers] a loop in a timer ends in one report and the next save reloads; a bundle that loops at load ends the same way and the old app stays", async () => {
    const run = await CliRun.start(target, "watchdog-recovers", labelApp("LOOP1", "setTimeout(() => { for (;;) { /* never returns */ } }, 300);"), { env: { SCX_WATCHDOG_MS: "400" } });

    try {
      await run.untilFirstFrame();
      await until("the watchdog's report", () => (run.errorLines().length === 1 ? true : undefined));
      expect(run.errorLines()[0]).toContain("the dev watchdog");

      run.saveWrite(labelApp("AFTER1"));
      await run.untilReloads(1);
      await run.untilShowing("AFTER1");

      run.saveWrite(labelApp("LOOP2", "for (;;) { /* at load */ }"));
      await until("the kept reload", () => (run.kept() === 1 ? true : undefined));
      expect(run.errorLines().length).toBe(2);
      expect(run.showing("AFTER1")).toBe(true);
      expect(run.alive()).toBe(true);

      run.saveWrite(labelApp("AFTER2"));
      await run.untilReloads(2);
      await run.untilShowing("AFTER2");
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[first-frame-whole] the first frame after a reload equals a fresh snapshot of the same bundle, and the edited label is a different picture", async () => {
    const run = await CliRun.start(target, "first-frame-whole", labelApp("BEFORE"));

    try {
      await run.untilFirstFrame();
      await until("the first picture", () => (existsSync(join(run.snaps, "first.png")) ? true : undefined));
      run.saveWrite(labelApp("AFTER"));
      await run.untilReloads(1);
      await until("the reload's picture", () => (existsSync(join(run.snaps, "reload-1.png")) ? true : undefined));

      const first = readTrace(run.trace).find((line) => line.type === "frame");
      const fresh = join(run.directory, "fresh.png");
      const bundle = join(run.directory, "fresh.js");

      writeFileSync(bundle, await (await buildApp(run.entry, "app")).script.text());
      const snapped = await runExecutable("scx-app", ["--bundle", bundle, "--size", "800x600", "--scale", String(first?.scale ?? 1), "--snap", fresh], {}, 55_000, target.backend);

      expect(snapped.code).toBe(0);
      const after = loadPng(join(run.snaps, "reload-1.png"));
      const same = comparePixels(after, loadPng(fresh));
      const edited = comparePixels(loadPng(join(run.snaps, "first.png")), after);

      saveJson(join(run.directory, "pixels.json"), { reloadVsFresh: same, beforeVsAfter: edited });
      expect(readTrace(run.trace).find((line) => line.cause?.includes("reload"))?.drawn).toBe(true);
      expect(same.pixels).toBe(0);
      expect(edited.pixels).toBeGreaterThan(0);
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[handoff-hook] the hook is called on every reload with the old document and then the new one: nothing by default, the keyed nodes by path with the probe", async () => {
    const keyed = (inner: string): string => `import { render } from "@scx/solid";

render(() => (
  <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#336699" }}>
    ${inner}
  </view>
));
`;

    const both = keyed('<view key="a" style={{ width: 10, height: 10, fill: "#ffffff" }} /><view key="b" style={{ width: 10, height: 10, fill: "#ffffff" }} />');
    const one = keyed('<view key="a" style={{ width: 10, height: 10, fill: "#ffffff" }} />');
    const plain = await CliRun.start(target, "handoff-default", both);
    const probe = await CliRun.start(target, "handoff-probe", both, { env: { SCX_DEV_HANDOFF_PROBE: "1" } });

    try {
      for (const run of [plain, probe]) {
        await run.untilFirstFrame();
        run.saveWrite(one);
        await run.untilReloads(1);
      }

      const lines = (run: CliRun) => readTrace(run.trace).filter((line) => line.type === "handoff");

      expect(lines(plain)).toMatchObject([{ saved: 0, restored: 0 }]);
      // Three keyed nodes (page, page/a, page/b) were saved; the new tree has page and page/a.
      expect(lines(probe)).toMatchObject([{ saved: 3, restored: 2 }]);
    } finally {
      await plain.stop();
      await probe.stop();
    }
  }, TIMEOUT_MS);

  test("[cli-killed] a hard-killed CLI takes its host with it, and a host whose window closes ends the CLI", async () => {
    const killed = await CliRun.start(target, "cli-killed", labelApp("K"));

    try {
      await killed.untilFirstFrame();
      expect(killed.alive()).toBe(true);
      expect(await killed.killCli()).toBe(true);
    } finally {
      await killed.stop();
    }

    const closing = await CliRun.start(target, "cli-closes", labelApp("C"), { args: ["--exit-after-ms", "1500"] });

    try {
      await until("the CLI to end", () => (closing.cliAlive() ? undefined : true), 60_000);
      expect(closing.alive()).toBe(false);
    } finally {
      await closing.stop();
    }
  }, TIMEOUT_MS);

  test("[cli-refuses] a missing entry, a first build that fails, a missing host and a bad flag are one line, exit 2, and start nothing", async () => {
    const directory = freshDirectory(target, "cli-refuses");
    const broken = join(directory, "broken.tsx");
    const real = join(directory, "real.tsx");

    writeFileSync(broken, labelApp("X").replace("</text>", "</tex"));
    writeFileSync(real, labelApp("R"));
    const cli = (...args: string[]) => runProgram([CLI, ...args], { SCX_PRESET: target.backend.preset });

    const missing = await cli("dev", join(directory, "nope.tsx"));
    const failing = await cli("dev", broken);
    const hostless = await cli("dev", real, "--host", join(directory, "no-host.exe"));
    const nothing = await cli();
    const unknown = await cli("dev", real, "--bogus", "1");

    for (const refused of [missing, failing, hostless, nothing, unknown]) {
      expect(refused.code).toBe(2);
      expect(refused.text).not.toContain("host pid");
    }

    expect(missing.text).toContain("is not a file");
    expect(failing.text).toContain("the first build failed");
    expect(hostless.text).toContain("is not built");
    expect(unknown.text).toContain("unknown flag");
    expect(missing.text.trim().split(/\r?\n/u).filter((line) => line.startsWith("scx dev:")).length).toBe(1);
  }, TIMEOUT_MS);

  test("[bundle-same] scx bundle writes the bytes of packages/solid/bundle.ts --app, and refuses a missing entry and an unwritable output with exit 2", async () => {
    const directory = freshDirectory(target, "bundle-same");
    const entry = join("examples", "hello", "app.tsx");
    const ours = join(directory, "ours.js");
    const theirs = join(directory, "theirs.js");

    expect((await runProgram([CLI, "bundle", entry, "-o", ours])).code).toBe(0);
    expect((await runProgram([join("packages", "solid", "bundle.ts"), "--app", entry, theirs])).code).toBe(0);
    expect(Buffer.compare(readFileSync(ours), readFileSync(theirs))).toBe(0);

    const missing = await runProgram([CLI, "bundle", join(directory, "nope.tsx"), "-o", ours]);
    const unwritable = await runProgram([CLI, "bundle", entry, "-o", directory]);

    expect(missing.code).toBe(2);
    expect(missing.text.trim().split(/\r?\n/u).length).toBe(1);
    expect(unwritable.code).toBe(2);
    expect(unwritable.text).toContain("cannot write");
  }, TIMEOUT_MS);
});

/** What the memory row gates at one reload: the Windows private working set, or on the Mac the footprint without graphics memory, with vmmap's text saved. */
async function gatedMemory(pid: number, directory: string, reload: number): Promise<{ gated: number; footprint?: number; graphics?: number }> {
  if (process.platform !== "darwin") return { gated: await privateBytes(pid) };
  const vmmap = await readVmmap(pid);

  ensureDirectory(directory);
  writeFileSync(join(directory, `vmmap-reload-${reload}.txt`), vmmap.text);

  return { gated: vmmap.gated, footprint: vmmap.footprint, graphics: vmmap.graphics };
}

describe.each(MEASURED.map((target) => [target.label, target] as const))("scx dev measured on %s", (_label, target) => {
  test("[memory-50-reloads] the private working set (Mac: footprint without graphics memory) after reload 50 is within 5 MB of reload 5", async () => {
    const run = await CliRun.start(target, "memory-50-reloads", labelApp("R000"));
    const directory = join(ROOT, target.label);
    const series: { reload: number; bytes: number }[] = [];
    const gatedPoints: Record<number, Awaited<ReturnType<typeof gatedMemory>>> = {};

    try {
      await run.untilFirstFrame();

      for (let reload = 1; reload <= 50; reload += 1) {
        const label = `R${String(reload).padStart(3, "0")}`;

        run.saveWrite(labelApp(label));
        await run.untilReloads(reload);
        await run.untilShowing(label);

        if (reload === 1 || reload % 5 === 0) series.push({ reload, bytes: await privateBytes(run.pid) });

        if (reload === 5 || reload === 50) gatedPoints[reload] = await gatedMemory(run.pid, directory, reload);
      }

      const at = (reload: number): number => series.find((point) => point.reload === reload)?.bytes ?? 0;
      const gated = (reload: number): number => gatedPoints[reload]?.gated ?? 0;
      const delta = gated(50) - gated(5);

      saveJson(join(directory, "memory-series.json"), {
        metric: process.platform === "darwin" ? "footprint" : "private working set",
        series,
        delta5to50: at(50) - at(5),
        gatedMetric: process.platform === "darwin" ? "footprint minus graphics-owned memory (vmmap --summary)" : "private working set",
        gated: gatedPoints,
        gatedDelta5to50: delta,
      });
      // A host that died on a reload (a write to the freed document, found by this row) is no longer there.
      expect(run.alive()).toBe(true);
      expect(gated(5)).toBeGreaterThan(0);
      expect(delta).toBeLessThan(5 * MEGABYTE);
      expect(run.errorLines()).toEqual([]);
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[one-device] a reload makes no second adapter or device, and the reload time is reported (median of 20)", async () => {
    const run = await CliRun.start(target, "one-device", labelApp("T000"), { env: { SCX_TRACE_STARTUP: "1" } });
    const toFrame: number[] = [];

    try {
      await run.untilFirstFrame();

      for (let save = 1; save <= 20; save += 1) {
        const frames = run.frameTimes().length;
        const started = Date.now();

        run.saveWrite(labelApp(`T${String(save).padStart(3, "0")}`));
        await run.untilReloads(save);
        const drawn = await until("the frame after the reload", () => (run.frameTimes().length > frames ? run.frameTimes()[frames] : undefined));

        toFrame.push((drawn ?? started) - started);
        // The frame line goes to stdout and reload_presented to the trace file, so the frame can be seen before its trace line is.
        await until(`reload_presented ${save}`, () => (run.presented().length >= save ? true : undefined));
        await Bun.sleep(150);
      }

      const sinceWrite = run.presented().map((line) => line.sinceWriteMs ?? 0);
      const loads = run.reloadLines().map((line) => line.loadMs ?? 0);
      const lines = run.err.split(/\r?\n/u);
      const adapters = lines.filter((line) => line.includes(": adapter "));
      const startups = lines.filter((line) => line.startsWith('{"type":"startup"'));
      const created = lines.join("\n").split('"renderer_created"').length - 1;

      saveJson(join(ROOT, target.label, "reload-times.json"), {
        saves: 20,
        saveToFrameMs: { median: median(toFrame), min: Math.min(...toFrame), max: Math.max(...toFrame), all: toFrame },
        bundleWrittenToFrameMs: { median: median(sinceWrite), all: sinceWrite },
        hostLoadMs: { median: median(loads), all: loads },
      });

      expect(adapters.length).toBe(1);
      expect(startups.length).toBe(1);
      expect(created).toBe(1);
      expect(sinceWrite.length).toBe(20);
      expect(median(toFrame)).toBeLessThan(1000);
    } finally {
      await run.stop();
    }
  }, TIMEOUT_MS);

  test("[no-dev-no-cost] without --dev nothing is polled: idle CPU is 0, and the dev-only flags are refused", async () => {
    const directory = freshDirectory(target, "no-dev-no-cost");
    const bundle = join(directory, "idle.js");
    const entry = join(directory, "idle.tsx");

    writeFileSync(entry, labelApp("IDLE"));
    writeFileSync(bundle, await (await buildApp(entry, "app")).script.text());
    const host = binary("scx-app", target.backend);
    const args = (ms: number): string[] => ["--bundle", bundle, "--size", "320x200", "--exit-after-ms", String(ms)];
    const short = await idleRun(host, args(2000));
    const long = await idleRun(host, args(12_000));
    const idle = (long.cpuMs - short.cpuMs) / 10_000;
    const devShort = await idleRun(host, ["--dev", ...args(2000)]);
    const devLong = await idleRun(host, ["--dev", ...args(12_000)]);
    const measured = { withoutDevIdleShare: idle, withDevIdleShare: (devLong.cpuMs - devShort.cpuMs) / 10_000, short, long, devShort, devLong };

    saveJson(join(ROOT, target.label, "idle-cpu.json"), measured);
    console.log(`[no-dev-no-cost] ${JSON.stringify(measured)}`);
    // Without --dev the exit is the only deadline: nothing polls.
    expect(idleCountProblems(short.stats, long.stats)).toEqual([]);
    expect(long.stats.deadlines).toBe(1);

    if (TIME_GATED) expect(idle).toBeLessThan(0.02);

    for (const flag of [["--dev-parent", "1"], ["--dev-snaps", join(directory, "snaps")]]) {
      const refused = await runExecutable("scx-app", ["--bundle", bundle, ...flag], {}, 55_000, target.backend);

      expect(refused.code).toBe(2);
      expect(refused.stderr).toContain("need --dev");
    }
  }, TIMEOUT_MS);
});

describe("scx dev --web", () => {
  test.skipIf(!WEB_BUILT || !hasBrowser())("[web-reload] an edit of the label reaches the page in Helium: the tree dump shows the new text, and nothing is cached", async () => {
    const directory = freshDirectory({ label: "web", backend: BACKENDS[0]! }, "web-reload");
    const entry = join(directory, "app.tsx");
    const port = 18_900 + (process.pid % 500);

    writeFileSync(entry, labelApp("WEB1"));
    const cli = Bun.spawn([process.execPath, CLI, "dev", "--web", entry, "--port", String(port)], { stdout: "pipe", stderr: "pipe" });
    let output = "";

    void (async () => {
      for await (const chunk of cli.stdout) output += new TextDecoder().decode(chunk);
    })();

    await until("the dev server", () => (output.includes("scx dev: http") ? true : undefined), 60_000);
    const launched = await launch(findBrowser());

    try {
      const page = await openBlank(launched);

      await page.send("Page.navigate", { url: `http://127.0.0.1:${port}/dev.html?gpu=0` });
      expect(await page.ready()).toBe("ok");
      const dumpOf = (): Promise<string> => page.json<string>("scxPage.dumpOnly()");

      expect(await dumpOf()).toContain("WEB1");
      expect((await fetch(`http://127.0.0.1:${port}/apps/dev.js`)).headers.get("cache-control")).toBe("no-store");
      expect(await (await fetch(`http://127.0.0.1:${port}/__scx/generation`)).text()).toBe("2");

      writeFileSync(entry, labelApp("WEB2"));

      const shown = await until("the new label", async () => {
        try {
          return (await dumpOf()).includes("WEB2") ? true : undefined;
        } catch {
          // The page is reloading: the context the call asked is gone.
          return undefined;
        }
      }, 30_000, 100).catch(() => false);

      expect(shown).toBe(true);
      expect(await dumpOf()).not.toContain("WEB1");
      saveJson(join(directory, "result.json"), { browser: launched.browser.name, label: "WEB2", generation: await (await fetch(`http://127.0.0.1:${port}/__scx/generation`)).text() });
      page.close();
    } finally {
      cli.kill();
      await cli.exited;
      await stop(launched);
    }
  }, TIMEOUT_MS);
});

describe("scx dev leaves nothing behind", () => {
  test("[no-leftovers] a CLI that ends removes its temp folder, and no host of the suite is left alive", async () => {
    const directory = freshDirectory({ label: "temp", backend: BACKENDS[0]! }, "no-leftovers");
    const entry = join(directory, "app.tsx");

    writeFileSync(entry, labelApp("TEMP"));
    const child = Bun.spawn([process.execPath, CLI, "dev", entry, "--host", binary("scx-app"), "--", "--exit-after-ms", "2000"], { stdout: "pipe", stderr: "pipe" });
    const [out, , code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
    const folder = /scx dev: (.*)app\.js/u.exec(out)?.[1] ?? "";
    const pid = Number(/host pid (\d+)/u.exec(out)?.[1]);

    expect(code).toBe(0);
    expect(folder.startsWith(tmpdir())).toBe(true);
    expect(existsSync(folder)).toBe(false);
    expect(pidAlive(pid)).toBe(false);
    expect(killStrays()).toEqual([]);
    mkdirSync(ROOT, { recursive: true });
  }, TIMEOUT_MS);
});
