import type { Host, HostBuffers } from "../../../packages/solid/src/host.ts";

import { UNSUPPORTED } from "../../../packages/solid/src/service.ts";
import { APPLY, STAT } from "./scx-module.ts";
import type { ScxModule } from "./scx-module.ts";

/**
 * The browser's Host (plan section 2): the five functions @scx/solid calls, over the engine in WebAssembly memory. The
 * app bundles run unchanged: they write ops through OpWriter into typed arrays that are views of the module's own memory,
 * so no op is copied.
 *
 * Ways this can give wrong results, written before the code (the list is also in engine/wasm/README.md, each with its E2E case in
 * tools/e2e/wasm.test.ts):
 *
 *  1. Memory grows (a bigger tree, a larger string) and the ArrayBuffer under every view is detached, so a view reads as
 *     empty or a write goes nowhere. buffers() builds views over the module's current buffer on every call, the module's
 *     HEAPU8 is read fresh each time and never stored, and OpWriter asks again when a view's length is 0.
 *  2. A pointer is read before the module is created, or after a failed create. The engine throws a message that names the
 *     failing call instead of using pointer 0.
 *  3. The engine refuses a batch (a bad op) and the page carries on as if it applied. apply() returns the status and the
 *     page keeps the reason and detail of the first refusal, and the harness fails the run on it.
 *  4. measure() and hitTest() are asked before anything was applied or laid out. The engine applies and lays out first,
 *     like the native bridge.
 *  5. The events view is stale after memory growth, like every other view: buffers() builds it fresh, and dispatchEvents()
 *     reads the cursors through a new view each time (tools/e2e/wasm.test.ts [memory-growth], with a tap after the growth).
 */

const SCRATCH_DOUBLES = 16;

export type Capture = { readonly width: number; readonly height: number; readonly rgba: Uint8Array };

export type ApplyOutcome = { readonly status: number; readonly reason: string; readonly detail: string };

export class WasmEngine {
  private readonly module: ScxModule;
  private created = false;
  private frameWanted = false;
  /** The batch being written had a chunk refused, and the writer has not dropped it yet. */
  private chunkRefused = false;
  private firstRefusal: ApplyOutcome | undefined;
  private dispatchCallback: (() => void) | undefined;
  private dispatchProblemCount = 0;
  private firstDispatchProblem: string | undefined;
  private dispatchProblemSinceMark: string | undefined;

  constructor(module: ScxModule) {
    this.module = module;
  }

  private text(pointer: number): string {
    return this.module.UTF8ToString(pointer);
  }

  private requireCreated(call: string): void {
    if (!this.created) throw new Error(`${call} was called before the engine was created`);
  }

  /** The engine's last error message. */
  error(): string {
    return this.text(this.module._scx_error());
  }

  addFont(bytes: Uint8Array, weight: number): void {
    const pointer = this.module._malloc(bytes.length);

    // The malloc may have grown the memory: HEAPU8 is read after it.
    this.module.HEAPU8.set(bytes, pointer);
    const status = this.module._scx_add_font(pointer, bytes.length, weight);

    this.module._free(pointer);

    if (status !== 0) throw new Error(`scx_add_font failed: ${this.error()}`);
  }

  create(opWords: number, stringBytes: number, atlasSide: number, clearRgba: number, useGpu: boolean, widthPx: number, heightPx: number): void {
    const status = this.module._scx_create(opWords, stringBytes, atlasSide, clearRgba, useGpu ? 1 : 0, widthPx, heightPx);

    if (status !== 0) throw new Error(`scx_create failed: ${this.error()}`);
    this.created = true;
  }

  /** The host @scx/solid finds as globalThis.__scx_host. */
  host(): Host {
    return {
      buffers: () => this.buffers(),
      flushChunk: () => {
        this.applyCommitted();
        const taken = this.module._scx_flush_chunk() === 1;

        this.chunkRefused = !taken;

        return taken;
      },
      discardChunks: () => {
        this.applyCommitted();
        this.module._scx_discard_chunks();
        this.chunkRefused = false;
      },
      requestFrame: () => {
        this.frameWanted = true;
      },
      measure: (id) => this.module._scx_measure(id),
      hitTest: (x, y) => this.module._scx_hit_test(x, y),
      onDispatch: (callback) => {
        this.dispatchCallback = callback;
      },
      // The services are C++ on the desktop: in a browser every call fails at once, and no answer ever comes.
      serviceCall: () => UNSUPPORTED,
      serviceCancel: () => undefined,
      onAnswers: () => undefined,
    };
  }

  /**
   * Applies the batches that committed and wait for a frame, before the writer's next one is flushed or dropped: the engine takes
   * no COMMIT in a chunk, and both of those empty the buffer. Once a chunk of that batch was refused there is nothing to apply,
   * and applying would reject the batch the writer is about to drop.
   */
  private applyCommitted(): void {
    if (!this.chunkRefused) this.apply();
  }

  /** Routes a pointer input into the event buffer: kind 0 down, 1 up, 2 cancel. Returns the records made. */
  pointer(kind: 0 | 1 | 2, x: number, y: number, timeMs: number): number {
    this.requireCreated("pointer()");

    return this.module._scx_pointer(kind, x, y, timeMs);
  }

  /** The window rect of a node, [x, y, width, height], or undefined for an id that is not live. */
  measureRect(id: number): readonly number[] | undefined {
    this.requireCreated("measureRect()");

    if (this.module._scx_measure(id) === 0) return undefined;
    const scratch = new Float64Array(this.module.HEAPU8.buffer, this.module._scx_scratch_ptr(), SCRATCH_DOUBLES);

    return [scratch[0] ?? 0, scratch[1] ?? 0, scratch[2] ?? 0, scratch[3] ?? 0];
  }

  /** The id of the topmost node at the point, or 0 (applies and lays out first). */
  hitTest(x: number, y: number): number {
    this.requireCreated("hitTest()");

    return this.module._scx_hit_test(x, y);
  }

  /** A press: down then up at the same point. */
  tap(x: number, y: number, timeMs: number): number {
    return this.pointer(0, x, y, timeMs) + this.pointer(1, x, y, timeMs);
  }

  /**
   * One dispatch for the records waiting, at the start of a frame (frame order of plan section 4): a header JS broke is
   * counted and the buffer reset; otherwise the app's function runs once, and a throw is counted. Returns whether JS was
   * entered.
   */
  dispatchEvents(): boolean {
    this.requireCreated("dispatchEvents()");

    if (this.module._scx_events_check() !== 0) {
      this.recordDispatchProblem(`events: ${this.text(this.module._scx_events_problem())}`);
      this.module._scx_events_clear();

      return false;
    }

    if (this.module._scx_events_pending() === 0 || this.dispatchCallback === undefined) {
      this.module._scx_events_clear();

      return false;
    }

    try {
      this.dispatchCallback();
    } catch (failure) {
      this.recordDispatchProblem(`dispatch: ${failure instanceof Error ? failure.message : String(failure)}`);
    }

    if (this.module._scx_events_check() !== 0) {
      this.recordDispatchProblem(`events: ${this.text(this.module._scx_events_problem())}`);
    }

    this.module._scx_events_clear();
    this.frameWanted = true;

    return true;
  }

  private withText<T>(text: string, use: (pointer: number, size: number) => T): T {
    const size = this.module.lengthBytesUTF8(text);
    const pointer = this.module._malloc(size + 1);

    this.module.stringToUTF8(text, pointer, size + 1);

    try {
      return use(pointer, size);
    } finally {
      this.module._free(pointer);
    }
  }

  /** Hands the script (the JSON of a --script file) to the C++ machine. Throws the parse error. */
  scriptLoad(text: string): void {
    this.requireCreated("scriptLoad()");

    if (this.withText(text, (pointer, size) => this.module._scx_script_load(pointer, size)) !== 0) throw new Error(this.error());
  }

  /** Runs steps until one needs the page: 0 done, 1 failed, 2 pointer records to dispatch, 3 wait, 4 run until idle, 5 capture. */
  scriptNext(nowMs: number): number {
    return this.module._scx_script_next(nowMs);
  }

  /** The pending step is done; `error` is what went wrong while the page did it. Answers like scriptNext. */
  scriptResume(error: string | undefined, nowMs: number): number {
    if (error === undefined || error === "") return this.module._scx_script_resume(0, nowMs);

    return this.withText(error, (pointer) => this.module._scx_script_resume(pointer, nowMs));
  }

  scriptMs(): number {
    return this.module._scx_script_ms();
  }

  scriptPath(): string {
    return this.text(this.module._scx_script_path());
  }

  scriptError(): string {
    return this.text(this.module._scx_script_error());
  }

  scriptLog(): string {
    return this.text(this.module._scx_script_log());
  }

  /** The trees the script's tree steps wrote, in order. */
  scriptTrees(): readonly { readonly path: string; readonly text: string }[] {
    const trees: { path: string; text: string }[] = [];

    for (let index = 0; index < this.module._scx_script_tree_count(); index += 1) {
      trees.push({ path: this.text(this.module._scx_script_tree_path(index)), text: this.text(this.module._scx_script_tree_text(index)) });
    }

    return trees;
  }

  private recordDispatchProblem(message: string): void {
    this.dispatchProblemCount += 1;
    this.firstDispatchProblem ??= message;
    this.dispatchProblemSinceMark ??= message;
  }

  /** The first dispatch problem ever (a handler threw, or the event header was broken), or undefined. */
  dispatchError(): string | undefined {
    return this.firstDispatchProblem;
  }

  /** How many dispatch problems there have been: one per dispatch that threw and one per broken header. */
  dispatchErrorCount(): number {
    return this.dispatchProblemCount;
  }

  /** Starts the window that dispatchErrorSinceMark() reads. */
  markDispatchErrors(): void {
    this.dispatchProblemSinceMark = undefined;
  }

  /** The first dispatch problem since the last markDispatchErrors(), or undefined. */
  dispatchErrorSinceMark(): string | undefined {
    return this.dispatchProblemSinceMark;
  }

  /** How many records the last dispatch skipped because their node was gone (JS writes it into scratch). */
  droppedByJs(): number {
    return new Float64Array(this.module.HEAPU8.buffer, this.module._scx_scratch_ptr(), SCRATCH_DOUBLES)[8] ?? 0;
  }

  private buffers(): HostBuffers {
    this.requireCreated("buffers()");
    const heap = this.module.HEAPU8.buffer;

    return {
      ops: new Uint32Array(heap, this.module._scx_ops_ptr(), this.module._scx_ops_words()),
      strings: new Uint8Array(heap, this.module._scx_strings_ptr(), this.module._scx_strings_bytes()),
      scratch: new Float64Array(heap, this.module._scx_scratch_ptr(), SCRATCH_DOUBLES),
      events: new Uint32Array(heap, this.module._scx_events_ptr(), this.module._scx_events_words()),
      version: this.module._scx_protocol_version(),
    };
  }

  /** True once since the last call if the app asked for a frame (Solid commits a batch). */
  takeFrameRequest(): boolean {
    const wanted = this.frameWanted;

    this.frameWanted = false;

    return wanted;
  }

  apply(): ApplyOutcome {
    this.requireCreated("apply()");
    const status = this.module._scx_apply();

    const outcome: ApplyOutcome = status === APPLY.rejected
      ? { status, reason: this.text(this.module._scx_apply_reason()), detail: this.text(this.module._scx_apply_detail()) }
      : { status, reason: "none", detail: "" };

    if (status === APPLY.rejected && this.firstRefusal === undefined) this.firstRefusal = outcome;

    return outcome;
  }

  /** The first batch the engine refused, or undefined. */
  refusal(): ApplyOutcome | undefined {
    return this.firstRefusal;
  }

  setViewport(width: number, height: number, scale: number): void {
    this.requireCreated("setViewport()");
    this.module._scx_set_viewport(width, height, scale);
  }

  liveSet(slot: number, value: number): void {
    this.module._scx_live_set(slot, value);
  }

  /** Lays out, paints and draws one frame. Throws the engine's message when it cannot. */
  frame(): void {
    this.requireCreated("frame()");

    if (this.module._scx_frame() !== 0) throw new Error(`scx_frame failed: ${this.error()}`);
  }

  layout(): void {
    this.requireCreated("layout()");
    this.module._scx_layout();
  }

  /** Asks the next frame() to copy its render target into a buffer the engine maps (not through the canvas). */
  requestCapture(): void {
    this.requireCreated("requestCapture()");
    this.module._scx_capture_request();
  }

  /** The captured frame as tightly packed RGBA8, or undefined while the GPU has not finished. */
  capture(): Capture | undefined {
    if (this.module._scx_capture_ready() === 0) return undefined;
    const width = this.module._scx_capture_width();
    const height = this.module._scx_capture_height();
    const pointer = this.module._scx_capture_ptr();

    return { width, height, rgba: this.module.HEAPU8.slice(pointer, pointer + width * height * 4) };
  }

  /** The tree as JSON, laid out for the current viewport. */
  dump(): string {
    this.requireCreated("dump()");

    return this.text(this.module._scx_tree_dump());
  }

  /** The rect, relative to the parent, of the element with this key: [x, y, width, height]. */
  keyRect(key: string): readonly number[] | undefined {
    this.requireCreated("keyRect()");
    const bytes = this.module.lengthBytesUTF8(key) + 1;
    const pointer = this.module._malloc(bytes);

    this.module.stringToUTF8(key, pointer, bytes);
    const found = this.module._scx_key_rect(pointer);

    this.module._free(pointer);

    if (found === 0) return undefined;
    const scratch = new Float64Array(this.module.HEAPU8.buffer, this.module._scx_scratch_ptr(), SCRATCH_DOUBLES);

    return [scratch[0] ?? 0, scratch[1] ?? 0, scratch[2] ?? 0, scratch[3] ?? 0];
  }

  /** What the last frame cost, in nanoseconds (counts for visited, culled, emitted, glyphs). */
  stat(which: keyof typeof STAT): number {
    return this.module._scx_stat(STAT[which]);
  }

  adapter(): string {
    return this.text(this.module._scx_adapter());
  }

  gpuError(): string {
    return this.text(this.module._scx_gpu_error());
  }

  /** Allocates and frees a block, which grows the module's memory when it does not fit (the old buffer is detached). */
  forceGrowth(bytes: number): void {
    const pointer = this.module._malloc(bytes);

    if (pointer === 0) throw new Error(`the module could not allocate ${bytes} bytes`);
    this.module._free(pointer);
  }

  /** Bytes of memory the module has now: it only grows. */
  memoryBytes(): number {
    return this.module.HEAPU8.buffer.byteLength;
  }
}
