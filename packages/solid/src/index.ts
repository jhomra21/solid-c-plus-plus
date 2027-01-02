/**
 * @scx/solid: Solid 2 driving the scx engine tree. The compiler (babel-preset-solid, generate
 * "universal", moduleName "@scx/solid") emits calls to the renderer functions exported here, and the
 * renderer turns them into ops in the engine's buffers (renderer.ts, op-writer.ts).
 */

export {
  applyRef,
  bindLive,
  createComponent,
  createElement,
  createTextNode,
  effect,
  insert,
  insertNode,
  memo,
  mergeProps,
  ref,
  render,
  setProp,
  spread,
} from "./renderer.ts";

export { OpWriter, f32Bits, makeId } from "./op-writer.ts";

export { eventsView, installedHost, opsView, scratchView, stringsView } from "./host.ts";

export { measure } from "./measure.ts";

export { hitTest } from "./hit-test.ts";

export { pressCount } from "./events.ts";

export { ServiceError, service } from "./service.ts";

export type { JsonValue, ServiceCall } from "./service.ts";

export type { PressHandler } from "./events.ts";

export type { Host, HostBuffers } from "./host.ts";

export type { Child, TextElementProps } from "./jsx-types.ts";

export type { Color, Style } from "./style.ts";

export type { SceneNode } from "./shadow-tree.ts";

// What an app needs from Solid, so apps import one package and one copy of Solid is bundled.
export {
  For,
  Show,
  createEffect,
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  flush,
  onCleanup,
  untrack,
} from "solid-js";
