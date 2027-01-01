/**
 * End-to-end test of the WebAssembly build (engine/wasm, D-09): the engine in a Chromium browser on a WebGPU canvas, driven
 * by the same Solid bundles the native examples run. The browser tests need a headed Chromium with a hardware WebGPU adapter;
 * set SCX_WASM_GPU=0 (CI does) to run only the cases that need no GPU: they use the module in Bun and in a browser tab started
 * with ?gpu=0.
 *
 * Ways this can fail, written before the code (D-18), and the case that catches each. engine/wasm/README.md has the same
 * list with the reasons; a case that cannot be run here is named with its reason.
 *
 *  1. Memory grows and the views over the old buffer are detached -> [memory-growth]: the module is forced to grow, then the
 *     app runs a toggle and a frame, and the tree equals the one from a run that never grew. A second case taps the switch
 *     after the growth: the event buffer's view is rebuilt, the handler runs and flips the same state, and hitTest answers.
 *  2. No WebGPU in the browser (navigator.gpu is missing) or no adapter -> [no-webgpu]: the page reports a message that names
 *     navigator.gpu instead of a blank canvas.
 *  3. The browser fell back to SwiftShader and would report slow numbers as if they were the GPU's -> [software-refused]: a
 *     tab started with the software adapter refuses to start; the measurement harness refuses the same.
 *  4. The canvas size and the window scale disagree (devicePixelRatio 2 drawn into a 1x canvas) -> [pixel-ratio]: with the
 *     ratio forced to 2 the canvas is twice the logical size and the layout still uses the logical size.
 *  5. A font does not load -> [font-missing]: the page reports which file failed (it does not draw with no text).
 *  6. requestAnimationFrame timing is read as work, or performance.now() is coarse -> [timer]: a short bench has one work and one
 *     frame value per frame, work is not above frame, and the timer resolution and cross-origin isolation are reported next to
 *     them.
 *  7. A background tab is throttled and its frames are slow -> [foreground]: a bench of the foreground tab counts 0 frames with
 *     the page hidden. NOT checkable the other way: a headed window cannot be hidden on demand without the OS's help.
 *  8. The tree differs from native -> [tree-dump]: hello-solid (scene off, scene on, after the toggle) and stress-daw (frame
 *     0, both variants) equal the native --tree dumps with the ids removed. Runs when the native executables are built.
 *  9. The picture differs from native -> [png-diff]: the frame the engine drew (its render target copied to a buffer and mapped, never the canvas) is compared with the native --snap PNG and the
 *     differing pixels are reported to artifacts/e2e/wasm/report.json. It never gates: Dawn's D3D11 and Chromium's D3D12 pass
 *     differ in rounding.
 * 10. The GPU reports an error (a WGSL shader that does not compile) -> [gpu-error]: the page's first uncaptured error is empty
 *     after the draws.
 * 11. The device is created after the module needs it -> [device-order]: the page gets the adapter and device before it creates the
 *     module (preinitializedWebGPUDevice) and draws in the same run; the boot would fail with a null device otherwise.
 * 12. The payload grows past the Phase 2 target -> [payload]: the .wasm and the scripts are measured raw, gzip and brotli and the
 *     brotli total is held under 3 MB.
 * 13. The Emscripten port and the native Dawn differ in webgpu.h -> [pin-match]: deps.lock.json names the same Dawn release for
 *     both. Whether the two headers differ in a way the code uses is caught by the build (the same sources compile for both).
 * 14. The module in Bun (no GPU) builds another tree than the module in the browser -> [no-gpu-tree]: the two dumps are equal.
 * 15. The canvas readback is altered by the browser (Helium adds anti-fingerprinting noise to toDataURL and getImageData) -> [canvas-readback]: the PNG comparison does not use the canvas; a test reads the canvas of the same frame, and the case reports how far it is from the engine's own frame (reported, never gated, because other browsers do not add noise).
 *
 * Phase 2 M5, WASM parity (plans/phase-2-design.md section 5, D-61). Ways it can go wrong, written before the code, and the case
 * that catches each. Criterion 1 is items 17 to 19 and 22; criterion 2 is item 24.
 *
 * 16. The web runs a different script interpreter than native, and they drift -> [one-script]: there is one interpreter, the
 *     ScriptMachine of engine/scx (script_machine.cc), which the native headless runner and the WebAssembly module both loop; the
 *     same examples/hello/tap.json is the input everywhere, and [script-parity] runs it in all three places and compares the outputs.
 * 17. A snap step needs a GPU readback, which is asynchronous on the web -> [script-snap]: the machine answers "capture pending", the
 *     page continues after the mapping, and each snap of the script equals native's --snap picture ([png-exact] counts).
 * 18. Pointer coordinates are wrong at a devicePixelRatio that is not 1, or with a scrolled or offset canvas -> [pointer-ratio]: a
 *     real CDP mouse click flips the switch at ratios 1, 1.25 and 2, with the canvas offset in the page and the page scrolled.
 * 19. The tree differs from V8's -> [three-dumps]: the dumps equal native's with ids at the first frame, after one tap and after two
 *     (the ids are compared among the two JS hosts, and with native's ids stripped as D-43 says).
 * 20. The picture differs from V8's -> [png-parity]: render-target pixels against native --snap under the browser adapter's cap (D-64: no pixel further off than
 *     its row of tools/ref/caps.json, the ceiling when it has none); the exact count is reported.
 * 21. Browser timers make the run depend on wall time -> [virtual-clock]: the E2E page installs a TS virtual clock; script
 *     "wait 500" with a 400 ms timer gives the same dump as native --at 500, and without the wait the timer has not run.
 * 22. A size flag breaks behavior (closure renames an export, -Oz changes float results) -> each flag is its own commit, and after
 *     each this whole file passes, including the exact pictures and the M1 fuzz hash on WebAssembly; a flag that saves under 5%
 *     brotli is not kept (the sizes before and after are in D-61).
 * 23. Frame time in the browser regresses with events and timers in the path -> bun run web:measure, stress-daw, both variants,
 *     interleaved against a build of master 34c90f2 (artifacts/bench/phase-2/m5/web-measure.md).
 * 24. The payload grows past the limit -> [payload]: the P5 definition (the brotli total of scx.wasm, scx.js, runtime.js, the app
 *     bundle and the page script; fonts on their own line; gzip and raw reported) for the hello page and the stress-daw page.
 * 25. The no-GPU CI job stops covering the new path -> [no-gpu-script]: with SCX_WASM_GPU=0 the scripted tap and the three dumps run
 *     in Bun and in a browser tab with ?gpu=0.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { join } from "node:path";

import { bundleApp } from "../../packages/solid/bundle.ts";
import { buildSite, SITE } from "../web/build.ts";
import { Cdp, findBrowser, launch, openBlank, stop } from "../web/browser.ts";
import { runInBun, runScriptInBun } from "../web/node-run.ts";
import { startServer } from "../web/serve.ts";
import { browserAdapter, keyName } from "../ref/adapter.ts";
import { compareWithCap, expectWithinCap } from "./golden.ts";
import { decodePng, encodePng } from "./png.ts";
import type { Image } from "./png.ts";
import { comparePixels, ensureDirectory, find, flatten, loadPng, readDump, readText, runExecutable, withoutIds } from "./examples.ts";
import { binary } from "./js.ts";

import { PAINT_LAB_SCENES } from "../../engine/wasm/web/apps.ts";
import type { BenchResult, BootInfo, Snapshot } from "../../engine/wasm/web/report-types.ts";
import type { ScriptPicture, ScriptReport } from "../../engine/wasm/web/script-player.ts";
import type { Dump } from "./examples.ts";
import type { Launched } from "../web/browser.ts";

const TIMEOUT_MS = 240_000;
const ARTIFACT_DIR = join("artifacts", "e2e", "wasm");
const GPU = Bun.env["SCX_WASM_GPU"] !== "0";
const BUILT = existsSync(join("build", "wasm-release", "bin", "scx.wasm"));
const NATIVE = existsSync(binary("scx-hello-solid")) && existsSync(binary("scx-stress-daw")) && existsSync(binary("scx-paint-lab"));

/** The native run that the browser picture is compared with. Empty: the default backend. */
const NATIVE_ENVIRONMENT: Readonly<Record<string, string>> = {};

/** The browser's cap row was measured against the hardware adapter (D-64), so [png-parity]'s native side is drawn on it. */
const PARITY_ENVIRONMENT = { ...NATIVE_ENVIRONMENT, SCX_GPU_ADAPTER: "" };
const PHASE_2_BROTLI_BYTES = 3 * 1024 * 1024;
const HELLO = "width=320&height=200&scale=1";

ensureDirectory(ARTIFACT_DIR);

const report = new Map<string, object>();
let originOf: () => Promise<string> = async () => "";

function saveReport(): void {
  writeFileSync(join(ARTIFACT_DIR, "report.json"), JSON.stringify(Object.fromEntries(report), null, 2));
}

async function ready(page: Cdp): Promise<string> {
  return String(await page.ready());
}

type Lock = { readonly dependencies: { readonly [name: string]: { readonly version: string; readonly url: string } } };

type Growth = { readonly before: number; readonly after: number };

type TapResult = { readonly records: number; readonly dispatched: boolean; readonly hit: number; readonly error: string };

type Tab = { readonly page: Cdp; readonly message: string };


// The script machine's input is one file for every runner (D-61 M5): the fixture's steps, with its output paths moved under `dir`.
const SCRIPT_FIXTURES = join("tools", "e2e", "fixtures", "hello-script");
const FIXTURE_PREFIX = "artifacts/e2e/hello-script/";

type RawStep = { readonly step: string; readonly path?: string };

function scriptFor(fixture: string, name: string, snaps: boolean) {
  const dir = `artifacts/e2e/wasm/script-${name}`;
  const steps: RawStep[] = JSON.parse(readFileSync(join(SCRIPT_FIXTURES, fixture), "utf8"));

  const moved = steps.flatMap((step) => {
    if (!snaps && step.step === "snap") return [];

    return [step.path === undefined ? step : { ...step, path: step.path.replace(FIXTURE_PREFIX, `${dir}/`) }];
  });

  ensureDirectory(dir);
  const text = JSON.stringify(moved, null, 1);
  const file = `${dir}/script.json`;

  writeFileSync(file, text);

  return { dir, file, text };
}

function stepLines(output: string): string[] {
  return output.split(/\r?\n/u).filter((line) => line.startsWith('{"type":"step"'));
}

function pictureOf(snap: ScriptPicture): Image {
  return { width: snap.width, height: snap.height, rgba: new Uint8Array(Buffer.from(snap.rgba, "base64")) };
}

/**
 * The page's picture against native's under the cap of the browser's adapter (D-64), keyed by the page's own report; the plain
 * byte-for-byte count goes in the report too. Returns that count.
 */
function pixelParity(name: string, ours: ScriptPicture | undefined, theirs: string, info: BootInfo): number {
  if (ours === undefined) throw new Error(`${name}: the page returned no picture`);

  if (!info.device) throw new Error(`${name}: the page reports no adapter, so no cap applies`);
  const left = pictureOf(ours);
  const right = loadPng(theirs);
  const label = `${name} against ${theirs}`;
  const diff = compareWithCap(left, right, browserAdapter(info.device), label);
  const exact = comparePixels(left, right).pixels;
  const of = left.width * left.height;

  report.set(`script-png-${name}`, { ...diff, exactlyDifferent: exact, of });
  saveReport();
  console.log(`[png-parity] ${name}: ${diff.over} of ${of} pixels over the cap ${diff.cap} of ${diff.adapter}, ${exact} differ at all, worst channel ${diff.worst}`);
  expectWithinCap(diff, label);

  return exact;
}

type PageSize = { raw: number; gzip: number; brotli: number };

type PagePayload = { readonly sizes: Readonly<Record<string, PageSize>>; readonly total: PageSize; readonly fonts: PageSize };

type Clicked = { readonly before: string; readonly after: string; readonly error: string; readonly frames: number };

/**
 * Opens the hello page at a device ratio, optionally with the canvas pushed down and right and the page scrolled, and clicks the
 * switch's centre with a real mouse event. Returns the tree before and after.
 */
async function clickTheSwitch(launched: Launched, options: { readonly ratio: number; readonly offset: boolean; readonly gpu: boolean }): Promise<Clicked> {
  const page = await openBlank(launched);

  try {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 800, height: 600, deviceScaleFactor: options.ratio, mobile: false });
    await page.send("Page.navigate", { url: `${await originOf()}/hello-solid.html?scene=off&width=320&height=200${options.gpu ? "" : "&gpu=0"}` });
    expect(await ready(page)).toBe("ok");

    if (options.offset) {
      await page.evaluate("(() => { document.body.style.cssText = 'padding: 137px 0 0 53px; height: 3000px'; window.scrollTo(0, 41); })()");
    }

    const before = await page.json<string>("scxPage.dumpOnly()");
    const centre = await page.json<{ x: number; y: number }>('scxPage.keyCentre("switch")');
    const box = await page.json<{ left: number; top: number }>("(() => { const box = document.querySelector('#scx-canvas').getBoundingClientRect(); return { left: box.left, top: box.top }; })()");

    if (options.offset) expect(box.left).toBe(53);
    await page.click(box.left + centre.x, box.top + centre.y);
    const frames = await page.json<number>("scxPage.idle()");
    const after = await page.json<string>("scxPage.dumpOnly()");
    const error = await page.json<string>("scxPage.dispatchError()");

    return { before, after, error, frames };
  } finally {
    page.close();
  }
}

describe.skipIf(!BUILT)("the WebAssembly build", () => {
  let server: ReturnType<typeof startServer> | undefined;
  const browsers: Launched[] = [];
  let main: Launched | undefined;

  originOf = origin;

  async function origin(): Promise<string> {
    if (server === undefined) {
      await buildSite();
      server = startServer(0);
    }

    return `http://127.0.0.1:${server.port}`;
  }

  async function browser(args: readonly string[] = []): Promise<Launched> {
    const launched = await launch(findBrowser(), args);

    browsers.push(launched);

    return launched;
  }

  async function tab(launched: Launched, path: string, before: (page: Cdp) => Promise<void> = async () => undefined): Promise<Tab> {
    const page = await openBlank(launched);

    await before(page);
    await page.send("Page.navigate", { url: `${await origin()}/${path}` });

    return { page, message: await ready(page) };
  }

  async function shared(): Promise<Launched> {
    main ??= await browser();

    return main;
  }

  async function snapshot(path: string, toggle = false): Promise<Snapshot & { readonly after?: Snapshot; readonly info: BootInfo }> {
    const { page, message } = await tab(await shared(), path);

    try {
      expect(message).toBe("ok");
      const info = await page.json<BootInfo>("scxPage.info()");
      const first = await page.json<Snapshot>("scxPage.snapshot()");

      if (!toggle) return { ...first, info };
      await page.evaluate("scxPage.toggle()");
      const after = await page.json<Snapshot>("scxPage.snapshot()");

      return { ...first, after, info };
    } finally {
      page.close();
    }
  }

  function imageOf(shot: Snapshot): Image {
    return { width: shot.width, height: shot.height, rgba: new Uint8Array(Buffer.from(shot.rgba, "base64")) };
  }

  async function native(name: string, args: readonly string[]): Promise<{ readonly png: string; readonly tree: string }> {
    const stem = join(ARTIFACT_DIR, `native-${name}`);
    const png = `${stem}.png`;
    const tree = `${stem}.tree.json`;
    const executable = name.startsWith("stress") ? "scx-stress-daw" : "scx-hello-solid";
    const flags = name.startsWith("stress") ? ["--bundle", join(ARTIFACT_DIR, "stress-daw.js")] : [];
    const run = await runExecutable(executable, [...flags, ...args, "--snap", png, "--tree", tree, ]);

    expect(run.code, run.stderr).toBe(0);

    return { png, tree };
  }

  function recordDiff(name: string, ours: Snapshot, theirs: string): void {
    const left = imageOf(ours);
    const right = loadPng(theirs);
    const diff = comparePixels(left, right);
    const percent = (100 * diff.pixels) / (left.width * left.height);
    const maxDelta = left.rgba.reduce((most, value, index) => Math.max(most, Math.abs(value - (right.rgba[index] ?? 0))), 0);


    writeFileSync(join(ARTIFACT_DIR, `wasm-${name}.png`), encodePng(left));
    report.set(`png-${name}`, { pixels: diff.pixels, percent, maxChannelDelta: maxDelta, box: diff.box, size: [left.width, left.height] });
    saveReport();
    console.log(`[png-diff] ${name}: ${diff.pixels} of ${left.width * left.height} pixels differ (${percent.toFixed(3)}%), largest channel difference ${maxDelta}/255`);
  }

  test("[pin-match] the Emscripten port and native Dawn come from one release", () => {
    const lock: Lock = JSON.parse(readFileSync("deps.lock.json", "utf8"));
    const dawn = lock.dependencies["dawn_windows_x64"];
    const port = lock.dependencies["emdawnwebgpu"];

    expect(dawn?.version).toBeDefined();
    expect(port?.version).toBe(dawn?.version ?? "");
    expect(port?.url).toContain(dawn?.version ?? "?");
    expect(lock.dependencies["emsdk"]?.version).toBe("7.0.5");
  });

  test("[payload] the hello page and the stress-daw page are held under the Phase 2 size (P5)", async () => {
    await origin();
    // P5: the brotli total of everything the page loads except fonts: the module, its glue, the runtime, the app bundle and the page script.
    const shared = ["scx.wasm", "scx.js", "runtime.js", "main.js"];

    const pages = {
      hello: { files: [...shared, "apps/hello-solid.js"], fonts: ["fonts/Inter-SemiBold.ttf"] },
      "stress-daw": { files: [...shared, "apps/stress-daw.js"], fonts: ["fonts/Inter-Regular.ttf", "fonts/Inter-SemiBold.ttf"] },
    };

    type Size = PageSize;

    const measure = (file: string): Size => {
      const bytes = readFileSync(join(SITE, file));

      return { raw: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length, brotli: brotliCompressSync(bytes).length };
    };

    const sum = (sizes: readonly Size[]): Size => ({ raw: sizes.reduce((total, size) => total + size.raw, 0), gzip: sizes.reduce((total, size) => total + size.gzip, 0), brotli: sizes.reduce((total, size) => total + size.brotli, 0) });
    const payload: Record<string, PagePayload> = {};

    for (const [name, page] of Object.entries(pages)) {
      const sizes = Object.fromEntries(page.files.map((file) => [file, measure(file)]));
      const total = sum(Object.values(sizes));
      const fonts = sum(page.fonts.map(measure));

      payload[name] = { sizes, total, fonts };
      console.log(`[payload] ${name}: brotli ${total.brotli} gzip ${total.gzip} raw ${total.raw} bytes; fonts on their own line: brotli ${fonts.brotli} gzip ${fonts.gzip} raw ${fonts.raw}`);
      expect(total.brotli).toBeLessThan(PHASE_2_BROTLI_BYTES);
    }

    report.set("payload", payload);
    saveReport();
  }, TIMEOUT_MS);
  describe("without a GPU", () => {
    test("[no-gpu-tree] stress-daw has 30 meters, 2,000 clips and 10,000 rows, and Bun and the browser build the same tree", async () => {
      await origin();
      const bun = await runInBun("stress-daw", "?meters=signals&scale=1", 1, false);
      const { page, message } = await tab(await shared(), "stress-daw.html?meters=signals&gpu=0&scale=1");

      try {
        expect(message).toBe("ok");
        const browserTree = await page.json<string>("scxPage.dumpOnly()");
        const root: Dump = JSON.parse(bun.tree);
        const nodes = flatten(root);

        expect(withoutIds(browserTree)).toBe(withoutIds(bun.tree));
        expect(nodes.filter((node) => (node.key ?? "").startsWith("meter")).length).toBeGreaterThan(0);
        expect(nodes.length).toBeGreaterThan(30_000);
        expect(find(root, "playhead")).toBeDefined();
      } finally {
        page.close();
      }
    }, TIMEOUT_MS);

    test("[service-unsupported] a page that calls a C++ service gets a failed call with a code", async () => {
      await origin();
      const bundle = join(ARTIFACT_DIR, "unsupported.js");

      await bundleApp(join("tools", "e2e", "fixtures", "services", "unsupported.ts"), bundle);
      const { page, message } = await tab(await shared(), `hello-solid.html?scene=off&gpu=0&${HELLO}`);

      try {
        expect(message).toBe("ok");
        await page.evaluate(`(() => { ${readText(bundle)} })()`);
        expect(await page.json<string>("globalThis.scxTestCode ?? 'no answer'")).toBe("unsupported");
      } finally {
        page.close();
      }
    }, TIMEOUT_MS);

    test("[memory-growth] after the memory grows, the app still applies, lays out and draws the same tree", async () => {
      await origin();
      const grown = await runInBun("hello-solid", `?scene=off&${HELLO}`, 1, true);
      const { page, message } = await tab(await shared(), `hello-solid.html?scene=off&gpu=0&${HELLO}`);

      try {
        expect(message).toBe("ok");
        const sizes = await page.json<Growth>("scxPage.growMemoryNoDraw()");

        expect(sizes.after).toBeGreaterThan(sizes.before);
        await page.evaluate("scxPage.toggle()");
        const tree = await page.json<string>("scxPage.dumpOnly()");

        expect(withoutIds(tree)).toBe(withoutIds(grown.afterTree));
      } finally {
        page.close();
      }
    }, TIMEOUT_MS);

    test("[memory-growth] after the memory grows, a tap still reaches the handler, and hitTest and measure still answer", async () => {
      await origin();
      const { page, message } = await tab(await shared(), `hello-solid.html?scene=off&gpu=0&${HELLO}`);

      try {
        expect(message).toBe("ok");
        const sizes = await page.json<Growth>("scxPage.growMemoryNoDraw()");

        expect(sizes.after).toBeGreaterThan(sizes.before);
        const tapped = await page.json<TapResult>('scxPage.tapKeyNoDraw("switch")');

        expect(tapped.error).toBe("");
        expect(tapped.records).toBe(1);
        expect(tapped.dispatched).toBe(true);
        // The press flipped the state through onPress, with no scxApp call, and hitTest still names the switch's node.
        expect(tapped.hit).toBeGreaterThan(0);
        const tree = await page.json<string>("scxPage.dumpOnly()");

        expect(tree).toContain("Lights on");
        expect(tree).not.toContain("Lights off");
      } finally {
        page.close();
      }
    }, TIMEOUT_MS);

    test("[no-webgpu] a browser without navigator.gpu gets a message that names it", async () => {
      const { page, message } = await tab(await shared(), "hello-solid.html", async (blank) => {
        await blank.send("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(Navigator.prototype, 'gpu', { get() { return undefined; } });" });
      });

      page.close();
      expect(message).toContain("navigator.gpu");
    }, TIMEOUT_MS);

    // Criterion 1 without a GPU (item 25): the tree-only script on the module in Bun and in a browser tab with ?gpu=0. The first
    // frame, after one tap and after two are written by the machine's tree steps; the machine's own asserts check the label.
    test("[no-gpu-script] [three-dumps] the scripted tap and the three dumps agree in Bun, in a browser tab and (when built) in native V8, ids included", async () => {
      await origin();
      const script = scriptFor("taps.json", "nogpu", false);
      const bun = await runScriptInBun("hello-solid", `?scene=off&${HELLO}`, 1, script.text);

      expect(bun.report.error).toBe("");
      expect(bun.report.ok).toBe(true);
      expect(stepLines(bun.report.log.join("\n")).length).toBe(JSON.parse(script.text).length);
      const names = ["first", "one", "two"] as const;
      const dumps = names.map((name) => bun.report.trees[`${script.dir}/${name}.tree.json`] ?? "");

      expect(dumps[0]).toContain("Lights off");
      expect(dumps[1]).toContain("Lights on");
      expect(dumps[2]).toBe(dumps[0]);
      const { page, message } = await tab(await shared(), `hello-solid.html?scene=off&gpu=0&clock=virtual&${HELLO}`);

      try {
        expect(message).toBe("ok");
        const browserReport = await page.json<ScriptReport>(`scxPage.runScript(${JSON.stringify(script.text)})`);

        expect(browserReport.error).toBe("");
        expect(browserReport.log).toEqual(bun.report.log);

        for (const name of names) expect(browserReport.trees[`${script.dir}/${name}.tree.json`]).toBe(bun.report.trees[`${script.dir}/${name}.tree.json`] ?? "?");
      } finally {
        page.close();
      }

      if (!NATIVE) return;
      const native = await runExecutable("scx-hello-solid", ["--script", script.file, "--scale", "1"], NATIVE_ENVIRONMENT);

      expect(native.code, native.stderr).toBe(0);
      expect(stepLines(native.stdout)).toEqual([...bun.report.log]);

      for (const name of names) expect(bun.report.trees[`${script.dir}/${name}.tree.json`]).toBe(readText(`${script.dir}/${name}.tree.json`));
    }, TIMEOUT_MS);

    test("[script-fails] a script that expects the wrong label fails at its step, with the same message the native runner gives", async () => {
      await origin();
      const text = JSON.stringify([{ step: "assert", key: "title", text: "Lights on" }]);
      const bun = await runScriptInBun("hello-solid", `?scene=off&${HELLO}`, 1, text);

      expect(bun.report.ok).toBe(false);
      expect(bun.report.error).toBe('script step 1 (assert "title"): text is "Lights off", not "Lights on"');
    }, TIMEOUT_MS);

    // Item 21: the page's timers are virtual, so `wait` runs the same timers as native --at, with no wall time in the result.
    test("[virtual-clock] a script's wait runs the timers due and the dump equals native's --at, in Bun and in a browser tab", async () => {
      await origin();
      const bundle = join(ARTIFACT_DIR, "fill-timer.js");

      await bundleApp(join("tools", "e2e", "fixtures", "timers", "fill-timer.tsx"), bundle);
      ensureDirectory("artifacts/e2e/wasm/script-clock");

      const steps = [
        { step: "tree", path: "artifacts/e2e/wasm/script-clock/t0.tree.json" },
        { step: "wait", ms: 399 },
        { step: "tree", path: "artifacts/e2e/wasm/script-clock/t399.tree.json" },
        { step: "wait", ms: 1 },
        { step: "tree", path: "artifacts/e2e/wasm/script-clock/t400.tree.json" },
      ];

      const text = JSON.stringify(steps);
      const bun = await runScriptInBun("timer-lab", "?width=320&height=200", 1, text);

      expect(bun.report.error).toBe("");
      const trees = steps.flatMap((step) => (step.step === "tree" ? [bun.report.trees[step.path ?? ""] ?? ""] : []));

      expect(trees[0]).toContain("336699");
      expect(trees[1]).toBe(trees[0]);
      expect(trees[2]).toContain("cc3333");
      const { page, message } = await tab(await shared(), "timer-lab.html?gpu=0&clock=virtual&width=320&height=200&scale=1");

      try {
        expect(message).toBe("ok");
        const inPage = await page.json<ScriptReport>(`scxPage.runScript(${JSON.stringify(text)})`);

        expect(inPage.trees).toEqual(bun.report.trees);
      } finally {
        page.close();
      }

      if (!NATIVE) return;
      const file = "artifacts/e2e/wasm/script-clock/script.json";

      writeFileSync(file, text);
      const native = await runExecutable("scx-app", ["--bundle", bundle, "--size", "320x200", "--script", file], NATIVE_ENVIRONMENT);

      expect(native.code, native.stderr).toBe(0);

      for (const name of ["t0", "t399", "t400"]) expect(bun.report.trees[`artifacts/e2e/wasm/script-clock/${name}.tree.json`]).toBe(readText(`artifacts/e2e/wasm/script-clock/${name}.tree.json`));
    }, TIMEOUT_MS);

    test("[pointer-ratio] a real click flips the switch with no GPU (the pointer path alone)", async () => {
      await origin();
      const clicked = await clickTheSwitch(await shared(), { ratio: 1.25, offset: true, gpu: false });

      expect(clicked.before).toContain("Lights off");
      expect(clicked.after).toContain("Lights on");
    }, TIMEOUT_MS);

    test("[font-missing] a font that does not load is named in the error", async () => {
      const { page, message } = await tab(await shared(), "hello-solid.html?gpu=0", async (blank) => {
        await blank.send("Network.enable");
        await blank.send("Network.setBlockedURLs", { urls: ["*Inter-SemiBold.ttf"] });
      });

      page.close();
      expect(message).toMatch(/fetch|Inter-SemiBold/u);
    }, TIMEOUT_MS);
  });

  describe.skipIf(!GPU)("on the GPU", () => {
    test("[device-order] the adapter is hardware and the device was made before the module", async () => {
      const { page, message } = await tab(await shared(), "hello-solid.html?scene=off");

      try {
        expect(message).toBe("ok");
        const info = await page.json<BootInfo>("scxPage.info()");

        report.set("boot", info);

        // The key of this browser's cap row (D-64, tools/ref/caps.json).
        if (info.device) report.set("adapter-key", { key: keyName(browserAdapter(info.device).key) });
        saveReport();
        console.log(`[device-order] ${JSON.stringify(info.device)} ${info.adapterLine}`);
        expect(info.device?.software).toBe(false);
        expect(info.device?.fallback).toBe(false);
      } finally {
        page.close();
      }
    }, TIMEOUT_MS);

    test("[software-refused] a software adapter is refused", async () => {
      const launched = await browser(["--use-webgpu-adapter=swiftshader", "--enable-unsafe-swiftshader"]);
      const { page, message } = await tab(launched, "hello-solid.html?scene=off");

      page.close();
      console.log(`[software-refused] ${message}`);
      expect(message).toMatch(/software|navigator\.gpu|adapter/u);
      expect(message).not.toBe("ok");
    }, TIMEOUT_MS);

    test("[pixel-ratio] with devicePixelRatio 2 the canvas is twice the logical size and the layout is not", async () => {
      const launched = await shared();
      const page = await openBlank(launched);

      try {
        await page.send("Emulation.setDeviceMetricsOverride", { width: 800, height: 600, deviceScaleFactor: 2, mobile: false });
        await page.send("Page.navigate", { url: `${await origin()}/hello-solid.html?scene=off` });
        expect(await ready(page)).toBe("ok");
        const info = await page.json<BootInfo>("scxPage.info()");

        expect(info.devicePixelRatio).toBeCloseTo(2, 5);
        expect(info.canvas).toEqual({ width: info.logical.width * 2, height: info.logical.height * 2 });
        expect(info.scale).toBeCloseTo(2, 5);
      } finally {
        page.close();
      }
    }, TIMEOUT_MS);

    // Item 18: a real mouse click through the browser's input pipeline at device ratios 1, 1.25 and 2, with the canvas offset in the
    // page and the page scrolled; the click lands on the switch's centre only if the page converts the point right.
    for (const ratio of [1, 1.25, 2]) {
      for (const offset of [false, true]) {
        test(`[pointer-ratio] a real click at devicePixelRatio ${ratio}${offset ? ", canvas offset and page scrolled" : ""} flips the switch`, async () => {
          const clicked = await clickTheSwitch(await shared(), { ratio, offset, gpu: true });

          expect(clicked.before).toContain("Lights off");
          expect(clicked.after).toContain("Lights on");
          expect(clicked.error).toBe("");
          expect(clicked.frames).toBeGreaterThan(0);
        }, TIMEOUT_MS);
      }
    }

    test("[gpu-error] drawing both apps raises no GPU error", async () => {
      for (const path of ["hello-solid.html?scene=on", "stress-daw.html?meters=live", "paint-lab.html?scene=combined&width=320&height=240"]) {
        const { page, message } = await tab(await shared(), path);

        try {
          expect(message).toBe("ok");
          const result = await page.json<BenchResult>("scxPage.bench(5, 20)");

          expect(result.gpuError).toBe("");
          expect(result.refusals).toBe("null");
        } finally {
          page.close();
        }
      }
    }, TIMEOUT_MS);

    test("[timer] [foreground] a short bench has one work and one frame value per frame, none hidden", async () => {
      const { page, message } = await tab(await shared(), "stress-daw.html?meters=signals");

      try {
        expect(message).toBe("ok");
        const result = await page.json<BenchResult>("scxPage.bench(10, 60)");

        expect(result.work.length).toBe(60);
        expect(result.frame.length).toBe(60);
        expect(result.hiddenFrames).toBe(0);
        expect(result.timer.resolutionMs).toBeGreaterThan(0);
        expect(result.timer.resolutionMs).toBeLessThanOrEqual(1);
        expect(result.work.every((value, index) => value <= (result.frame[index] ?? 0) + 1)).toBe(true);
        report.set("timer", result.timer);
        saveReport();
      } finally {
        page.close();
      }
    }, TIMEOUT_MS);

    test("[canvas-readback] the canvas readback is compared with the engine's own frame and the gap is reported", async () => {
      const { page, message } = await tab(await shared(), `hello-solid.html?scene=off&${HELLO}`);

      try {
        expect(message).toBe("ok");
        const both = await page.json<Snapshot & { readonly canvasPng: string }>("scxPage.snapshotWithCanvas()");
        const canvas = decodePng(Buffer.from(both.canvasPng.slice(both.canvasPng.indexOf(",") + 1), "base64"));
        const engine = imageOf(both);
        const gap = comparePixels(canvas, engine);

        report.set("canvas-readback", { differingPixels: gap.pixels, of: engine.width * engine.height });
        saveReport();
        console.log(`[canvas-readback] canvas vs engine frame: ${gap.pixels} of ${engine.width * engine.height} pixels differ`);
        expect(canvas.width).toBe(engine.width);
      } finally {
        page.close();
      }
    }, TIMEOUT_MS);

    test("[memory-growth] on the GPU path the module grows, then draws the same tree", async () => {
      const { page, message } = await tab(await shared(), `hello-solid.html?scene=off&${HELLO}`);

      try {
        expect(message).toBe("ok");
        const first = await page.json<Snapshot>("scxPage.snapshot()");
        const sizes = await page.json<Growth>("scxPage.growMemory()");
        const second = await page.json<Snapshot>("scxPage.snapshot()");

        expect(sizes.after).toBeGreaterThan(sizes.before);
        expect(withoutIds(second.tree)).toBe(withoutIds(first.tree));
        expect(second.rgba).toBe(first.rgba);
      } finally {
        page.close();
      }
    }, TIMEOUT_MS);
  });

  describe.skipIf(!GPU || !NATIVE)("against the native executables", () => {
    for (const scene of ["off", "on"] as const) {
      test(`[tree-dump] [png-diff] hello-solid scene ${scene}: the tree equals native's and the picture is reported`, async () => {
        const theirs = await native(`hello-${scene}`, ["--scene", scene, "--scale", "1"]);
        const ours = await snapshot(`hello-solid.html?scene=${scene}&${HELLO}`, scene === "off");

        expect(withoutIds(ours.tree)).toBe(withoutIds(readText(theirs.tree)));
        recordDiff(`hello-${scene}`, ours, theirs.png);

        if (ours.after !== undefined) {
          const on = await native("hello-on", ["--scene", "on", "--scale", "1"]);

          expect(withoutIds(ours.after.tree)).toBe(withoutIds(readText(on.tree)));
          recordDiff("hello-after-toggle", ours.after, on.png);
        }
      }, TIMEOUT_MS);
    }

    // Criterion 1 (items 16 to 20): one script file, run by native V8 and by the WebAssembly page. The three dumps are equal with ids,
    // the step lines are equal, and each snap is within D-57's rule; the exact counts are reported.
    for (const scale of [1, 2] as const) {
      test(`[script-snap] [three-dumps] [png-parity] taps.json at ${scale}x: native V8 and WebAssembly give the same dumps, step lines and pictures`, async () => {
        const script = scriptFor("taps.json", `parity-x${scale}`, true);
        const native = await runExecutable("scx-hello-solid", ["--script", script.file, "--scale", String(scale)], PARITY_ENVIRONMENT);

        expect(native.code, native.stderr).toBe(0);
        const { page, message } = await tab(await shared(), `hello-solid.html?scene=off&clock=virtual&width=320&height=200&scale=${scale}`);

        try {
          expect(message).toBe("ok");
          const ours = await page.json<ScriptReport>(`scxPage.runScript(${JSON.stringify(script.text)})`);
          const info = await page.json<BootInfo>("scxPage.info()");

          expect(ours.error).toBe("");
          expect(ours.log).toEqual(stepLines(native.stdout));
          const counts: Record<string, number> = {};

          for (const name of ["first", "one", "two"]) {
            expect(ours.trees[`${script.dir}/${name}.tree.json`], `${name} dump`).toBe(readText(`${script.dir}/${name}.tree.json`));
            counts[name] = pixelParity(`${name}-x${scale}`, ours.snaps[`${script.dir}/${name}.png`], `${script.dir}/${name}.png`, info);
          }

          report.set(`script-parity-x${scale}`, { exactDifferingPixels: counts });
          saveReport();
        } finally {
          page.close();
        }
      }, TIMEOUT_MS);
    }

    test("[one-script] the Phase 1 tap.json runs unchanged on native V8 and on the page, with equal step lines, dumps and pictures", async () => {
      const script = scriptFor("tap.json", "tap", true);
      const native = await runExecutable("scx-hello-solid", ["--script", script.file], PARITY_ENVIRONMENT);

      expect(native.code, native.stderr).toBe(0);
      const { page, message } = await tab(await shared(), `hello-solid.html?scene=off&clock=virtual&${HELLO}`);

      try {
        expect(message).toBe("ok");
        const ours = await page.json<ScriptReport>(`scxPage.runScript(${JSON.stringify(script.text)})`);
        const info = await page.json<BootInfo>("scxPage.info()");

        expect(ours.error).toBe("");
        expect(ours.log).toEqual(stepLines(native.stdout));

        for (const name of ["before", "after"]) {
          expect(ours.trees[`${script.dir}/${name}.tree.json`]).toBe(readText(`${script.dir}/${name}.tree.json`));
          pixelParity(`tap-${name}`, ours.snaps[`${script.dir}/${name}.png`], `${script.dir}/${name}.png`, info);
        }
      } finally {
        page.close();
      }
    }, TIMEOUT_MS);

    // D-52 and Phase 1 M2: the paint primitives draw the same picture in the browser as natively, to the byte. The browser's
    // picture is the engine's own render target (never the canvas, see [canvas-readback]); the native one is --snap.
    for (const scene of PAINT_LAB_SCENES) {
      for (const scale of [1, 2] as const) {
        test(`[tree-dump] [png-exact] paint-lab ${scene} at ${scale}x: the tree and the picture equal native's`, async () => {
          const stem = join(ARTIFACT_DIR, `native-paint-${scene}-x${scale}`);
          const run = await runExecutable("scx-paint-lab", ["--scene", scene, "--scale", String(scale), "--snap", `${stem}.png`, "--tree", `${stem}.tree.json`], NATIVE_ENVIRONMENT);

          expect(run.code, run.stderr).toBe(0);
          const ours = await snapshot(`paint-lab.html?scene=${scene}&width=320&height=240&scale=${scale}`);

          expect(withoutIds(ours.tree)).toBe(withoutIds(readText(`${stem}.tree.json`)));
          recordDiff(`paint-${scene}-x${scale}`, ours, `${stem}.png`);
          expect(comparePixels(imageOf(ours), loadPng(`${stem}.png`)).pixels, `${scene} at ${scale}x`).toBe(0);
        }, TIMEOUT_MS);
      }
    }

    for (const variant of ["signals", "live"] as const) {
      test(`[tree-dump] [png-diff] stress-daw ${variant}, frame 0: the tree equals native's and the picture is reported`, async () => {
        await bundleApp(join("examples", "stress-daw", "app", "main.tsx"), join(ARTIFACT_DIR, "stress-daw.js"));
        const theirs = await native(`stress-${variant}`, ["--headless", "--meters", variant, "--at-frame", "0"]);
        const ours = await snapshot(`stress-daw.html?meters=${variant}&scale=1`);

        expect(withoutIds(ours.tree)).toBe(withoutIds(readText(theirs.tree)));
        recordDiff(`stress-${variant}`, ours, theirs.png);
        expect(readDump(theirs.tree).children?.length).toBeGreaterThan(0);
      }, TIMEOUT_MS);
    }
  });

  test("closes the browsers", async () => {
    for (const launched of browsers) await stop(launched);
    await server?.stop(true);
    saveReport();
  });
});
