/** The Emscripten module built from engine/wasm (build/wasm-release/bin/scx.js) as the page sees it. */

export type ScxModule = {
  /** Replaced by Emscripten whenever memory grows: always read it through the module, never keep it. */
  readonly HEAPU8: Uint8Array;
  _malloc(size: number): number;
  _free(pointer: number): void;
  _scx_add_font(data: number, size: number, weight: number): number;
  _scx_create(opWords: number, stringBytes: number, atlasSide: number, clearRgba: number, useGpu: number, widthPx: number, heightPx: number): number;
  _scx_error(): number;
  _scx_protocol_version(): number;
  _scx_ops_ptr(): number;
  _scx_ops_words(): number;
  _scx_strings_ptr(): number;
  _scx_strings_bytes(): number;
  _scx_scratch_ptr(): number;
  _scx_events_ptr(): number;
  _scx_events_words(): number;
  _scx_events_pending(): number;
  _scx_events_check(): number;
  _scx_events_problem(): number;
  _scx_events_clear(): void;
  _scx_events_take_dropped(): number;
  _scx_pointer(kind: number, x: number, y: number, timeMs: number): number;
  _scx_hit_test(x: number, y: number): number;
  _scx_script_load(text: number, size: number): number;
  _scx_script_next(nowMs: number): number;
  _scx_script_resume(error: number, nowMs: number): number;
  _scx_script_ms(): number;
  _scx_script_path(): number;
  _scx_script_error(): number;
  _scx_script_log(): number;
  _scx_script_tree_count(): number;
  _scx_script_tree_path(index: number): number;
  _scx_script_tree_text(index: number): number;
  _scx_flush_chunk(): number;
  _scx_discard_chunks(): void;
  _scx_apply(): number;
  _scx_apply_reason(): number;
  _scx_apply_detail(): number;
  _scx_set_viewport(width: number, height: number, scale: number): void;
  _scx_measure(id: number): number;
  _scx_key_rect(key: number): number;
  _scx_live_set(slot: number, value: number): void;
  _scx_layout(): void;
  _scx_frame(): number;
  _scx_capture_request(): void;
  _scx_capture_ready(): number;
  _scx_capture_ptr(): number;
  _scx_capture_width(): number;
  _scx_capture_height(): number;
  _scx_tree_dump(): number;
  _scx_stat(which: number): number;
  _scx_adapter(): number;
  _scx_gpu_error(): number;
  UTF8ToString(pointer: number): string;
  stringToUTF8(text: string, pointer: number, maxBytes: number): void;
  lengthBytesUTF8(text: string): number;
};

export type ModuleOptions = {
  /** The device the page created; the engine's C++ takes it with emscripten_webgpu_get_device(). */
  readonly preinitializedWebGPUDevice?: { readonly lost: Promise<unknown> };
  readonly locateFile?: (file: string) => string;
};

export type CreateScx = (options: ModuleOptions) => Promise<ScxModule>;

/** What scx_stat(n) reads: the order of enum Stat in engine/wasm/include/scx/wasm/web_engine_wasm.h. */
export const STAT = {
  layout: 0,
  paint: 1,
  render: 2,
  acquire: 3,
  record: 4,
  submit: 5,
  apply: 6,
  visited: 7,
  culled: 8,
  emitted: 9,
  glyphs: 10,
} as const;

/** apply() answers, as ApplyStatus in engine/tree/include/scx/tree/decoder.h. */
export const APPLY = { applied: 0, pending: 1, rejected: 2 } as const;
