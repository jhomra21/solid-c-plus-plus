import type { RawNode } from "../gen/input-spec.ts";

/**
 * Pin of a harness bug the reload model found (nightly, seed 20261227): app A's Pressable throws, two taps in one dispatch write the
 * second error to the console, and after a reload to app B that line was still counted against B. The fix: the rig drops the console
 * lines it read before a reload that worked (hosts/reload-host.ts). The model has no examples, so reload-pins.prop.test.ts runs it.
 *
 * Actions: mountTwo(a, b); tap the Pressable twice in one burst; reload "ok".
 */
export type ReloadPair = { readonly a: readonly RawNode[]; readonly b: readonly RawNode[] };

export const OLD_APP_ERROR_AFTER_RELOAD: ReloadPair = {
  a: [{ abs: [0, 0], delay: 0, h: 0, handler: "throw", kind: "Pressable", parent: 0, w: 0 }],
  b: [{ abs: null, delay: 0, h: 0, handler: "none", kind: "View", parent: 0, w: 0 }],
};
