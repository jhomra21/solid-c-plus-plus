import { acquireDevice } from "./webgpu.ts";
import type { AcquiredDevice } from "./webgpu.ts";
import type { BenchResult, BootInfo, Growth, Snapshot, TapResult, TimerInfo } from "./report-types.ts";
import { appConfig, launchFor, parseSettings } from "./apps.ts";
import type { AppName, Launch, Settings } from "./apps.ts";
import { playScript } from "./script-player.ts";
import type { ScriptReport } from "./script-player.ts";
import { StressDriver } from "./stress-driver.ts";
import { VirtualClock } from "./virtual-clock.ts";
import { WasmEngine } from "./wasm-host.ts";
import type { CreateScx } from "./scx-module.ts";
import type { Capture } from "./wasm-host.ts";

/**
 * The page's side of the engine: boots the module, installs the Host, loads the app bundle, and runs frames the way the
 * native examples do (examples/hello-solid/app.cc, examples/stress-daw/stress.cc), but from requestAnimationFrame.
 */

const MAX_SETTLE_ROUNDS = 6;
const TIMER_SAMPLES = 20000;
const GROWTH_BYTES = 96 * 1024 * 1024;

const MAX_CAPTURE_WAITS = 400;
const CAPTURE_WAIT_MS = 5;
const BASE64_CHUNK = 0x8000;
const NS_PER_MS = 1e6;

// The virtual clock (?clock=virtual) replaces the page's timers for the app, so the page keeps the real ones for itself.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);

function toBase64(bytes: Uint8Array): string {
  let text = "";

  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK));
  }

  return btoa(text);
}

function ms(ns: number): number {
  return ns / NS_PER_MS;
}

function loadScript(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");

    script.src = url;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`cannot load ${url}`));
    document.head.append(script);
  });
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);

  if (!response.ok) throw new Error(`fetching ${url} failed: ${response.status}`);

  return new Uint8Array(await response.arrayBuffer());
}

export function timerInfo(): TimerInfo {
  let smallest = Infinity;
  let last = performance.now();

  for (let sample = 0; sample < TIMER_SAMPLES; sample += 1) {
    const now = performance.now();

    if (now > last) smallest = Math.min(smallest, now - last);
    last = now;
  }

  return { resolutionMs: smallest === Infinity ? 0 : smallest, crossOriginIsolated: self.crossOriginIsolated };
}

function nextFrame(): Promise<number> {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

export class Page {
  readonly name: AppName;
  readonly settings: Settings;
  private readonly engine: WasmEngine;
  private readonly canvas: HTMLCanvasElement;
  private readonly gpu: AcquiredDevice | undefined;
  private readonly scale: number;
  private stress: StressDriver | undefined;
  private frameNumber = 0;
  private clock: VirtualClock | undefined;
  private frameQueued = false;
  private frameDone: Promise<void> = Promise.resolve();

  private constructor(name: AppName, settings: Settings, engine: WasmEngine, canvas: HTMLCanvasElement, gpu: AcquiredDevice | undefined, scale: number) {
    this.name = name;
    this.settings = settings;
    this.engine = engine;
    this.canvas = canvas;
    this.gpu = gpu;
    this.scale = scale;
  }

  /** Starts everything: the device, the module, the fonts, the app. Throws a message that names what failed. */
  static async boot(name: AppName, search: string): Promise<Page> {
    const settings = parseSettings(name, search);
    const config = appConfig(name);
    const canvas = document.querySelector<HTMLCanvasElement>("#scx-canvas");

    if (canvas === null) throw new Error('the page has no <canvas id="scx-canvas">');
    const gpu = settings.noGpu ? undefined : await acquireDevice();

    if (gpu?.info.software === true && !settings.allowSoftware) {
      throw new Error(`the browser gave a software WebGPU adapter (${gpu.info.description || gpu.info.device}); refusing to run: its numbers would not be hardware numbers. Add ?software=1 to allow it.`);
    }

    const scale = settings.scale === 0 ? window.devicePixelRatio : settings.scale;
    const factory: { default: CreateScx } = await import(new URL("./scx.js", import.meta.url).href);
    const module = await factory.default(gpu === undefined ? {} : { preinitializedWebGPUDevice: gpu.device });
    const engine = new WasmEngine(module);

    for (const font of config.fonts) engine.addFont(await fetchBytes(new URL(`./fonts/${font.file}`, import.meta.url).href), font.weight);
    canvas.style.width = `${settings.width}px`;
    canvas.style.height = `${settings.height}px`;
    engine.create(config.opWords, config.stringBytes, config.atlasSide, config.clear, gpu !== undefined, Math.round(settings.width * scale), Math.round(settings.height * scale));
    engine.setViewport(settings.width, settings.height, scale);
    const page = new Page(name, settings, engine, canvas, gpu, scale);

    page.installClock();
    await page.loadApp(launchFor(name, settings));
    page.listenToPointer();

    return page;
  }

  /** The E2E page (?clock=virtual) gives the app a clock that only a script's wait moves. */
  private installClock(): void {
    if (!this.settings.virtualClock) return;
    this.clock = new VirtualClock();
    this.clock.install(globalThis);
  }

  private async loadApp(launch: Launch): Promise<void> {
    Object.assign(globalThis, { __scx_host: this.engine.host(), scxLaunch: launch });
    await loadScript(new URL("./runtime.js", import.meta.url).href);
    await loadScript(new URL(`./apps/${this.name}.js`, import.meta.url).href);
    await this.settle(true);
    this.engine.apply();
    this.engine.layout();

    if (this.name === "stress-daw") {
      this.stress = new StressDriver(this.engine, this.settings.live, this.settings.seed);
      this.stress.prepare();
    }
  }

  /**
   * Real pointer input: the canvas's own events, in logical points. The point is taken from the canvas's bounding box on screen,
   * so a page that scrolled, a canvas that is offset, and any devicePixelRatio or zoom give the same point (the CSS size of the
   * canvas is the window's logical size, and getBoundingClientRect is in the same CSS pixels as the event).
   */
  private listenToPointer(): void {
    const kinds: readonly (readonly [string, 0 | 1 | 2])[] = [["pointerdown", 0], ["pointerup", 1], ["pointercancel", 2]];

    for (const [type, kind] of kinds) {
      this.canvas.addEventListener(type, (event) => {
        if (!(event instanceof PointerEvent)) return;
        const box = this.canvas.getBoundingClientRect();
        const x = ((event.clientX - box.left) * this.settings.width) / box.width;
        const y = ((event.clientY - box.top) * this.settings.height) / box.height;

        this.engine.pointer(kind, x, y, Math.floor(performance.now()));
        this.queueFrame();
      });
    }
  }

  /** Draws the frame that serves the pointer records, once, at the next animation frame. */
  private queueFrame(): void {
    if (this.frameQueued) return;
    this.frameQueued = true;

    this.frameDone = nextFrame().then(async () => {
      this.frameQueued = false;

      if (this.gpu === undefined) {
        this.engine.dispatchEvents();
        await this.settle(true);
        this.engine.apply();
      } else {
        await this.step();
      }
    });
  }

  /** Resolves when the frame a pointer event asked for has been drawn (or applied, with no GPU). */
  async idle(): Promise<number> {
    await this.frameDone;

    return this.frameNumber;
  }

  /** The first problem a dispatch had, or "". */
  dispatchError(): string {
    return this.engine.dispatchError() ?? "";
  }

  /** Runs a script (the text of a --script file) with the one machine of engine/scx, on the virtual clock. */
  runScript(text: string): Promise<ScriptReport> {
    return playScript(
      {
        engine: this.engine,
        clock: this.clock,
        now: () => this.clock?.now() ?? performance.now(),
        settle: () => this.settle(true),
        capture: this.gpu === undefined ? undefined : () => this.captureFrame(),
      },
      text,
    );
  }

  private async captureFrame(): Promise<Capture> {
    this.engine.requestCapture();
    await this.step();

    return this.awaitCapture();
  }

  info(): BootInfo {
    return {
      app: this.name,
      device: this.gpu?.info,
      adapterLine: this.engine.adapter(),
      scale: this.scale,
      devicePixelRatio: window.devicePixelRatio,
      canvas: { width: this.canvas.width, height: this.canvas.height },
      logical: { width: this.settings.width, height: this.settings.height },
      protocol: 0,
      userAgent: navigator.userAgent,
      memoryBytes: this.engine.memoryBytes(),
    };
  }

  /**
   * Lets the microtasks Solid queues run (its flush, then the renderer's commit) and waits for the commit: the same order as
   * the native session's pump, which drains microtasks before it applies. Stops at the commit, or after a few rounds when
   * nothing changed.
   */
  private async settle(force: boolean): Promise<void> {
    for (let round = 0; round < MAX_SETTLE_ROUNDS; round += 1) {
      await Promise.resolve();

      if (this.engine.takeFrameRequest() && !force) return;
    }
  }

  /** One frame's host work: the app's JS, then apply, then the draw. Returns the stage times in milliseconds. */
  private async step(): Promise<{ readonly js: number }> {
    const started = performance.now();

    // Frame order of plan section 4: the records of pointer input reach JS before anything else runs.
    this.engine.dispatchEvents();

    if (this.stress === undefined) {
      await this.settle(false);
    } else {
      this.stress.tick(this.frameNumber);

      if (!this.settings.live) await this.settle(false);
    }

    const js = performance.now() - started;

    this.engine.apply();
    this.engine.frame();
    this.frameNumber += 1;

    return { js };
  }

  /** The centre of the element with this key, in window points: found in the tree dump, measured by the engine. */
  private centreOf(key: string) {
    type Node = { readonly id: number; readonly key?: string | null; readonly children?: readonly Node[] };

    // SAFETY: dump() is tree::dump_json, whose nodes have these fields.
    const root = JSON.parse(this.engine.dump()) as Node;

    const find = (node: Node): Node | undefined => {
      if (node.key === key) return node;

      for (const child of node.children ?? []) {
        const found = find(child);

        if (found !== undefined) return found;
      }

      return undefined;
    };

    const id = find(root)?.id;
    const rect = id === undefined ? undefined : this.engine.measureRect(id);

    if (rect === undefined) throw new Error(`no element has the key "${key}"`);

    return { x: (rect[0] ?? 0) + (rect[2] ?? 0) / 2, y: (rect[1] ?? 0) + (rect[3] ?? 0) / 2 };
  }

  /** The centre of the keyed element in window points (the page's click target for tests). */
  keyCentre(key: string): { readonly x: number; readonly y: number } {
    return this.centreOf(key);
  }

  /** Taps the centre of the keyed element and runs the frame's JS without drawing (no GPU needed). */
  async tapKeyNoDraw(key: string): Promise<TapResult> {
    const point = this.centreOf(key);
    const records = this.engine.tap(point.x, point.y, Math.floor(performance.now()));
    const dispatched = this.engine.dispatchEvents();

    await this.settle(true);
    this.engine.apply();

    return { ...point, records, dispatched, hit: this.engine.hitTest(point.x, point.y), error: this.engine.dispatchError() ?? "" };
  }

  /** Taps the centre of the keyed element and draws the frame that follows. */
  async tapKey(key: string): Promise<TapResult> {
    const point = this.centreOf(key);
    const records = this.engine.tap(point.x, point.y, Math.floor(performance.now()));

    await this.step();

    return { ...point, records, dispatched: records > 0, hit: this.engine.hitTest(point.x, point.y), error: this.engine.dispatchError() ?? "" };
  }

  /** The id of the topmost node at a point, or 0. */
  hitTest(x: number, y: number): number {
    return this.engine.hitTest(x, y);
  }

  /** Flips the hello switch the way a user does: a tap on its centre, dispatched and applied, not drawn. The app has no scxApp. */
  async toggle(): Promise<void> {
    const tapped = await this.tapKeyNoDraw("switch");

    if (tapped.error !== "") throw new Error(tapped.error);
  }

  /**
   * Draws the next frame and returns its tree and its pixels. The pixels come from the engine's render target (the surface
   * texture copied to a buffer and mapped), not from the canvas: a browser may add noise to canvas readback.
   */
  async snapshot(): Promise<Snapshot> {
    this.engine.requestCapture();
    await this.step();
    const image = await this.awaitCapture();

    return { tree: this.engine.dump(), rgba: toBase64(image.rgba), width: image.width, height: image.height };
  }

  /** The same frame, plus what the canvas gives back in the same task (a browser may alter it: README [canvas-readback]). */
  async snapshotWithCanvas(): Promise<Snapshot & { readonly canvasPng: string }> {
    this.engine.requestCapture();
    await this.step();
    const canvasPng = this.canvas.toDataURL("image/png");
    const image = await this.awaitCapture();

    return { tree: this.engine.dump(), rgba: toBase64(image.rgba), width: image.width, height: image.height, canvasPng };
  }

  private async awaitCapture(): Promise<Capture> {
    for (let attempt = 0; attempt < MAX_CAPTURE_WAITS; attempt += 1) {
      const image = this.engine.capture();

      if (image !== undefined) return image;
      await new Promise((resolve) => realSetTimeout(resolve, CAPTURE_WAIT_MS));
    }

    throw new Error(`the GPU did not finish the frame readback: ${this.engine.gpuError() || "no error reported"}`);
  }

  /** Runs frames from requestAnimationFrame and records what each cost. */
  async bench(warmup: number, frames: number): Promise<BenchResult> {
    const timer = timerInfo();
    const memoryBefore = this.engine.memoryBytes();

    const series: Record<"work" | "frame" | "js" | "apply" | "layout" | "paint" | "acquire" | "record" | "submit", number[]> = {
      work: [], frame: [], js: [], apply: [], layout: [], paint: [], acquire: [], record: [], submit: [],
    };

    let hidden = 0;
    let previous = await nextFrame();

    for (let index = 0; index < warmup + frames; index += 1) {
      const stamp = await nextFrame();
      const started = performance.now();
      const { js } = await this.step();
      const ended = performance.now();

      if (document.visibilityState !== "visible") hidden += 1;

      if (index >= warmup) {
        series.work.push(ended - started);
        series.frame.push(stamp - previous);
        series.js.push(js);
        series.apply.push(ms(this.engine.stat("apply")));
        series.layout.push(ms(this.engine.stat("layout")));
        series.paint.push(ms(this.engine.stat("paint")));
        series.acquire.push(ms(this.engine.stat("acquire")));
        series.record.push(ms(this.engine.stat("record")));
        series.submit.push(ms(this.engine.stat("submit")));
      }

      previous = stamp;
    }

    return {
      ...series,
      visited: this.engine.stat("visited"),
      culled: this.engine.stat("culled"),
      emitted: this.engine.stat("emitted"),
      glyphs: this.engine.stat("glyphs"),
      hiddenFrames: hidden,
      refusals: JSON.stringify(this.engine.refusal() ?? null),
      gpuError: this.gpu?.firstError() ?? this.engine.gpuError(),
      memoryBytesBefore: memoryBefore,
      memoryBytesAfter: this.engine.memoryBytes(),
      timer,
    };
  }

  refusal(): string {
    return JSON.stringify(this.engine.refusal() ?? null);
  }

  gpuError(): string {
    return this.gpu?.firstError() ?? "";
  }

  /** The tree without drawing, for runs with no GPU. */
  dumpOnly(): string {
    this.engine.apply();

    return this.engine.dump();
  }

  /** The same growth with no GPU: the tree is what is compared afterwards. */
  growMemoryNoDraw(): Growth {
    const before = this.engine.memoryBytes();

    this.engine.forceGrowth(GROWTH_BYTES);

    return { before, after: this.engine.memoryBytes() };
  }

  /** Forces the module's memory to grow, then draws a frame: the views built before the growth are detached and must be rebuilt. Returns the sizes. */
  async growMemory(): Promise<Growth> {
    const before = this.engine.memoryBytes();

    this.engine.forceGrowth(GROWTH_BYTES);
    await this.step();

    return { before, after: this.engine.memoryBytes() };
  }
}
