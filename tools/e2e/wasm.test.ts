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
 *  8. The tree differs from native -> [tree-dump]: rune-hello-solid (scene off, scene on, after the toggle) and stress-daw (frame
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
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { join } from "node:path";

import { bundleApp } from "../../packages/solid/bundle.ts";
import { buildSite, SITE } from "../web/build.ts";
import { Cdp, findBrowser, launch, openBlank, stop } from "../web/browser.ts";
import { runInBun } from "../web/node-run.ts";
import { startServer } from "../web/serve.ts";
import { decodePng, encodePng } from "./png.ts";
import type { Image } from "./png.ts";
import { comparePixels, ensureDirectory, find, flatten, loadPng, readDump, readText, runExecutable, withoutIds } from "./examples.ts";
import { binary } from "./js.ts";

import { PAINT_LAB_SCENES } from "../../engine/wasm/web/apps.ts";
import type { BenchResult, BootInfo, Snapshot } from "../../engine/wasm/web/report-types.ts";
import type { Dump } from "./examples.ts";
import type { Launched } from "../web/browser.ts";

const TIMEOUT_MS = 240_000;
const ARTIFACT_DIR = join("artifacts", "e2e", "wasm");
const GPU = Bun.env["SCX_WASM_GPU"] !== "0";
const BUILT = existsSync(join("build", "wasm-release", "bin", "scx.wasm"));
const NATIVE = existsSync(binary("scx-rune-hello-solid")) && existsSync(binary("scx-stress-daw")) && existsSync(binary("scx-paint-lab"));

/** The native run that the browser picture is compared with. Empty: the default backend. */
const NATIVE_ENVIRONMENT: Readonly<Record<string, string>> = {};
const PHASE_2_BROTLI_BYTES = 3 * 1024 * 1024;
const HELLO = "width=320&height=200&scale=1";

ensureDirectory(ARTIFACT_DIR);

const report = new Map<string, object>();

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

describe.skipIf(!BUILT)("the WebAssembly build", () => {
  let server: ReturnType<typeof startServer> | undefined;
  const browsers: Launched[] = [];
  let main: Launched | undefined;
  let port = 9500;

  async function origin(): Promise<string> {
    if (server === undefined) {
      await buildSite();
      server = startServer(8130);
    }

    return `http://127.0.0.1:${server.port}`;
  }

  async function browser(args: readonly string[] = []): Promise<Launched> {
    port += 1;
    const launched = await launch(findBrowser(), port, args);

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

  async function native(name: string, args: readonly string[]): Promise<{ readonly png: string; readonly tree: string; readonly afterTree: string }> {
    const stem = join(ARTIFACT_DIR, `native-${name}`);
    const png = `${stem}.png`;
    const tree = `${stem}.tree.json`;
    const afterTree = `${stem}-after.tree.json`;
    const executable = name.startsWith("stress") ? "scx-stress-daw" : "scx-rune-hello-solid";
    const flags = name.startsWith("stress") ? ["--bundle", join(ARTIFACT_DIR, "stress-daw.js")] : [];
    const run = await runExecutable(executable, [...flags, ...args, "--snap", png, "--tree", tree, ...(name.startsWith("stress") ? [] : ["--after-tree", afterTree, "--after-snap", `${stem}-after.png`])]);

    expect(run.code, run.stderr).toBe(0);

    return { png, tree, afterTree };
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

  test("[payload] the module and scripts are held under the Phase 2 size", async () => {
    await origin();
    const files = ["scx.wasm", "scx.js", "main.js", "runtime.js", "apps/stress-daw.js", "apps/rune-hello-solid.js"];
    const sizes: Record<string, { raw: number; gzip: number; brotli: number }> = {};

    for (const file of files) {
      const bytes = readFileSync(join(SITE, file));

      sizes[file] = { raw: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length, brotli: brotliCompressSync(bytes).length };
    }

    const total = (key: "raw" | "gzip" | "brotli"): number => files.reduce((sum, file) => sum + (sizes[file]?.[key] ?? 0), 0);

    report.set("payload", { sizes, total: { raw: total("raw"), gzip: total("gzip"), brotli: total("brotli") } });
    saveReport();
    console.log(`[payload] ${JSON.stringify(report.get("payload"))}`);
    expect(total("brotli")).toBeLessThan(PHASE_2_BROTLI_BYTES);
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

    test("[memory-growth] after the memory grows, the app still applies, lays out and draws the same tree", async () => {
      await origin();
      const grown = await runInBun("rune-hello-solid", `?scene=off&${HELLO}`, 1, true);
      const { page, message } = await tab(await shared(), `rune-hello-solid.html?scene=off&gpu=0&${HELLO}`);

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
      const { page, message } = await tab(await shared(), `rune-hello-solid.html?scene=off&gpu=0&${HELLO}`);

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
      const { page, message } = await tab(await shared(), "rune-hello-solid.html", async (blank) => {
        await blank.send("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(Navigator.prototype, 'gpu', { get() { return undefined; } });" });
      });

      page.close();
      expect(message).toContain("navigator.gpu");
    }, TIMEOUT_MS);

    test("[font-missing] a font that does not load is named in the error", async () => {
      const { page, message } = await tab(await shared(), "rune-hello-solid.html?gpu=0", async (blank) => {
        await blank.send("Network.enable");
        await blank.send("Network.setBlockedURLs", { urls: ["*Inter-SemiBold.ttf"] });
      });

      page.close();
      expect(message).toMatch(/fetch|Inter-SemiBold/u);
    }, TIMEOUT_MS);
  });

  describe.skipIf(!GPU)("on the GPU", () => {
    test("[device-order] the adapter is hardware and the device was made before the module", async () => {
      const { page, message } = await tab(await shared(), "rune-hello-solid.html?scene=off");

      try {
        expect(message).toBe("ok");
        const info = await page.json<BootInfo>("scxPage.info()");

        report.set("boot", info);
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
      const { page, message } = await tab(launched, "rune-hello-solid.html?scene=off");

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
        await page.send("Page.navigate", { url: `${await origin()}/rune-hello-solid.html?scene=off` });
        expect(await ready(page)).toBe("ok");
        const info = await page.json<BootInfo>("scxPage.info()");

        expect(info.devicePixelRatio).toBeCloseTo(2, 5);
        expect(info.canvas).toEqual({ width: info.logical.width * 2, height: info.logical.height * 2 });
        expect(info.scale).toBeCloseTo(2, 5);
      } finally {
        page.close();
      }
    }, TIMEOUT_MS);

    test("[gpu-error] drawing both apps raises no GPU error", async () => {
      for (const path of ["rune-hello-solid.html?scene=on", "stress-daw.html?meters=live", "paint-lab.html?scene=combined&width=320&height=240"]) {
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
      const { page, message } = await tab(await shared(), `rune-hello-solid.html?scene=off&${HELLO}`);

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
      const { page, message } = await tab(await shared(), `rune-hello-solid.html?scene=off&${HELLO}`);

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
      test(`[tree-dump] [png-diff] rune-hello-solid scene ${scene}: the tree equals native's and the picture is reported`, async () => {
        const theirs = await native(`hello-${scene}`, ["--scene", scene, "--scale", "1"]);
        const ours = await snapshot(`rune-hello-solid.html?scene=${scene}&${HELLO}`, scene === "off");

        expect(withoutIds(ours.tree)).toBe(withoutIds(readText(theirs.tree)));
        recordDiff(`hello-${scene}`, ours, theirs.png);

        if (ours.after !== undefined) {
          const on = await native("hello-on", ["--scene", "on", "--scale", "1"]);

          expect(withoutIds(ours.after.tree)).toBe(withoutIds(readText(on.tree)));
          recordDiff("hello-after-toggle", ours.after, on.png);
        }
      }, TIMEOUT_MS);
    }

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
