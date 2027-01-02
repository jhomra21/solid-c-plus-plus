/**
 * Planted bugs for the TypeScript side (D-63 Q2; the C++ ones come with the first C++ rule, as SCX_PLANTED_BUGS). A plant is a
 * source patch that tools/tear/plants/preload.ts applies to one file as Bun loads it, when SCX_PLANT_BUG names it. The shipped
 * code has no hook for it and nothing on disk changes. Each plant names the rule that must fail, and the test file that holds it.
 *
 * Ways a plant can fail to prove anything, each caught by `bun run test:tear:plant`:
 *  1. The patch does not apply (the code moved): the preload throws and the run reports it.
 *  2. The rule does not fail with the bug: the script fails.
 *  3. A test has no plant: the script fails and names it.
 */

export type PlantBase = {
  readonly name: string;
  /** The rule (the propTest title) that must fail with the bug in. */
  readonly rule: string;
  readonly test: string;
  /**
   * Proven by the nightly run only: the generator needs many cases to reach this bug (about a minute per proof on a CI runner), and the
   * per-commit tear steps must stay under 4 minutes. Its rule still runs on every commit.
   */
  readonly nightly?: true;
  /** A model with one assertion for several parts: the tag the failure message must start with (reload-checks.ts). */
  readonly part?: string;
};

/** A source patch, applied as Bun loads the file (the test process) and as it bundles the generated app. */
export type SourcePlant = PlantBase & {
  /** The file patched, from the repository root, with forward slashes. */
  readonly file: string;
  readonly find: string;
  readonly replace: string;
  /** The rule that catches it reads the native hosts only (a job with no native build skips the plant). */
  readonly needsNative?: true;
};

/** A bug compiled into the debug and asan builds of the engine (SCX_PLANTED_BUGS); the plant run sets SCX_PLANT_BUG for the child. */
export type NativePlant = PlantBase & { readonly native: true };

export type Plant = SourcePlant | NativePlant;

export function isNative(plant: Plant): plant is NativePlant {
  return "native" in plant;
}

const PROPS = "packages/solid/src/props.ts";
const CALL_SITE = "tools/tear/props/call-site.prop.test.ts";

const MOUNT = "tools/tear/props/mount.prop.test.ts";
const REPLAY = "tools/tear/props/replay.prop.test.ts";
const EDITS = "tools/tear/props/edits.prop.test.ts";
const PIXELS = "tools/tear/props/pixels.prop.test.ts";
const LAYOUT = "tools/tear/props/layout.prop.test.ts";
const BATCHES = "tools/tear/props/batches.prop.test.ts";
const METAMORPHIC = "tools/tear/props/metamorphic.prop.test.ts";
const HITS = "tools/tear/props/hits.prop.test.ts";
const TEXT = "tools/tear/props/text-layout.prop.test.ts";
const REFERENCE = "tools/tear/props/reference.prop.test.ts";
const TREE = "tools/tear/props/tree.prop.test.ts";
const TIMERS = "tools/tear/models/timers.tear.ts";
const INPUT = "tools/tear/models/input.tear.ts";
const RELOAD = "tools/tear/models/reload.tear.ts";
const SERVICES = "tools/tear/models/services.tear.ts";
const EDIT = "tools/tear/models/edit.tear.ts";
const EVENTS = "packages/solid/src/events.ts";
const SESSION = "tools/tear/hosts/session.ts";

/** The assertions of the T3 models (tools/tear/gen/input-model.ts): each needs a plant, as each rule of the property tests does. */
export const MODEL_RULES: readonly string[] = [
  "timer-order",
  "never-early",
  "cleared-never-fires",
  "nothing-overdue",
  "once-per-frame",
  "clock-is-driven",
  "idle-no-js",
  "pending-count",
  "press-is-the-hit",
  "overflow-counted",
  "removed-never-runs",
  "throw-once",
  "tree-matches-log",
  "log-total",
  "command-ran",
  "backends-agree",
  "reload-leaves-nothing",
  "service-settles-once",
  "service-own-session",
  "service-keeps-order",
  "service-busy-only-when-held",
  "service-writes-at-close",
  "service-wakes",
  "service-cancelled-never-runs",
  "service-ids-rise",
  "service-counts",
  "edit-matches-model",
  "undo-redo-roundtrip",
  "text-always-valid",
  "composition-never-in-text",
  "value-echo-is-noop",
  "stale-value-ignored",
  "app-write-lands",
];

export const PLANTS: readonly Plant[] = [
  {
    name: "explicit-max-ignored",
    rule: "invalid-stops-at-call-site",
    test: CALL_SITE,
    file: PROPS,
    find: "if (number > max) throw",
    replace: "if (info.max === null && number > max) throw",
  },
  {
    name: "min-bound-exclusive",
    rule: "valid-writes-apply",
    test: CALL_SITE,
    file: PROPS,
    find: "if (number < min) throw",
    replace: "if (number <= min) throw",
  },
  {
    name: "mount-min-exclusive",
    rule: "valid-never-fails",
    test: MOUNT,
    file: PROPS,
    find: "if (number < min) throw",
    replace: "if (number <= min) throw",
  },
  {
    name: "second-run-differs",
    rule: "replays-exactly",
    test: REPLAY,
    file: PROPS,
    find: "return f32Bits(numberOf(info, value));",
    replace: "return f32Bits(numberOf(info, value) + ((globalThis.__plantCalls = (globalThis.__plantCalls ?? 0) + 1) % 2));",
  },
  { name: "layout-negative-text-height", rule: "layout-sane", test: MOUNT, native: true },
  { name: "dump-text-width", rule: "backends-agree", test: MOUNT, native: true },
  { name: "reconcile-slot-reuse", rule: "edits-equal-fresh", test: EDITS, native: true },
  { name: "builder-text-key-dropped", rule: "backends-agree-cpp", test: EDITS, native: true },
  { name: "remove-keeps-node", rule: "nothing-left-behind", test: EDITS, file: "packages/solid/src/renderer.ts", find: "target.removed.push(node);", replace: "", needsNative: true },
  { name: "stale-paint-mark", rule: "retained-equals-full", test: PIXELS, native: true, nightly: true },
  { name: "clip-ignored-for-text", rule: "clip-holds", test: PIXELS, native: true },
  { name: "opacity-moves-layout", rule: "paint-props-move-nothing", test: LAYOUT, native: true },
  { name: "absolute-takes-flow", rule: "absolute-is-independent", test: LAYOUT, native: true },
  { name: "hit-right-edge-inclusive", rule: "hit-agrees-with-boxes", test: HITS, native: true },
  { name: "translate-half-pixel", rule: "translate-invariant", test: METAMORPHIC, native: true },
  { name: "wrapper-shifts-child", rule: "wrap-invariant", test: METAMORPHIC, native: true },
  { name: "zero-opacity-paints", rule: "invisible-changes-nothing", test: METAMORPHIC, native: true },
  { name: "later-siblings-fade", rule: "disjoint-order-free", test: METAMORPHIC, native: true },
  // T3: the model tests. `rule` is the name of the assertion that must fail.
  { name: "timer-tie-reversed", rule: "timer-order", test: TIMERS, native: true },
  { name: "timer-early", rule: "never-early", test: TIMERS, native: true },
  { name: "clear-interval-ignored", rule: "cleared-never-fires", test: TIMERS, native: true },
  { name: "overdue-at-now", rule: "nothing-overdue", test: TIMERS, native: true },
  { name: "now-off-by-one", rule: "clock-is-driven", test: TIMERS, native: true },
  { name: "idle-enters-js", rule: "idle-no-js", test: TIMERS, native: true },
  {
    name: "wasm-nesting-clamp-differs",
    rule: "backends-agree",
    test: TIMERS,
    file: "engine/wasm/web/virtual-clock.ts",
    find: "const NESTED_MIN_DELAY_MS = 4;",
    replace: "const NESTED_MIN_DELAY_MS = 3;",
    needsNative: true,
  },
  {
    name: "press-to-parent",
    rule: "press-is-the-hit",
    test: INPUT,
    file: EVENTS,
    find: "    entry.handler();",
    replace: "    (entry.node.parent === undefined ? entry : (binding.table.get(entry.node.parent.id) ?? entry)).handler();",
  },
  { name: "removed-handler-runs", rule: "removed-never-runs", test: INPUT, file: EVENTS, find: "if (entry === undefined || !entry.node.alive || !attached(entry.node)) return false;", replace: "if (entry === undefined) return false;" },
  { name: "insert-under-n0-lost", rule: "tree-matches-log", test: INPUT, file: "packages/solid/src/renderer.ts", find: "target.writer.insert(parent.id, node.id, before === undefined ? 0 : before.id);", replace: "if (parent.id !== 2) target.writer.insert(parent.id, node.id, before === undefined ? 0 : before.id);" },
  // The three below are bugs of the test host (tools/tear/hosts/session.ts): the rule must see a host that loses lines, drops a command or lies about its timers.
  { name: "host-loses-lines", rule: "log-total", test: TIMERS, file: SESSION, find: "else log.push(parsed);", replace: "else if (parsed.n % 5 !== 4) log.push(parsed);" },
  { name: "host-drops-command", rule: "command-ran", test: TIMERS, file: SESSION, find: "          try {\n            found?.();", replace: "          try {\n            void found;" },
  { name: "host-hides-timers", rule: "pending-count", test: TIMERS, file: SESSION, find: "nextTimer: this.clock.nextDue() ?? null", replace: "nextTimer: null" },
  { name: "throw-reported-twice", rule: "throw-once", test: INPUT, file: EVENTS, find: "for (const extra of failures.slice(1))", replace: "for (const extra of failures)" },
  // T4: reloads. One rule, six parts (the tag at the start of the failure message names the part).
  { name: "reload-keeps-paint-document", rule: "reload-leaves-nothing", part: "paint-detached", test: RELOAD, native: true },
  { name: "reload-keeps-old-timers", rule: "reload-leaves-nothing", part: "no-old-callbacks", test: RELOAD, native: true },
  { name: "reload-counts-old-timers", rule: "reload-leaves-nothing", part: "counts-equal-fresh", test: RELOAD, native: true },
  { name: "failed-reload-drops-tree", rule: "reload-leaves-nothing", part: "failed-keeps-a", test: RELOAD, native: true },
  { name: "reload-keeps-router", rule: "reload-leaves-nothing", part: "events-equal-fresh", test: RELOAD, native: true },
  { name: "reload-runs-old-bundle", rule: "reload-leaves-nothing", part: "tree-equals-fresh", test: RELOAD, native: true },
  // T5 part 3 (D-65): bugs the older rules could not reach.
  { name: "op-after-flush-dropped", rule: "small-buffer-equals-default", test: BATCHES, file: "packages/solid/src/op-writer.ts", find: "    this.ensureViews();\n\n    if (this.fits(wordCount, stringBytes)) return true;", replace: "    this.ensureViews();\n\n    if (this.fits(wordCount, stringBytes)) return false;" },
  { name: "dropped-batch-kept", rule: "dropped-batch-applies-nothing", test: BATCHES, file: "packages/solid/src/op-writer.ts", find: "this.host.discardChunks();", replace: "" },
  { name: "committed-batches-not-applied-first", rule: "dropped-batch-keeps-earlier", test: BATCHES, file: "engine/wasm/web/wasm-host.ts", find: "if (!this.chunkRefused) this.apply();", replace: "" },
  { name: "cycle-check-removed", rule: "edits-equal-fresh", test: EDITS, file: "packages/solid/src/renderer.ts", find: "if (isDescendantOf(parent, node)) throw new Error(\"insertNode: the parent is inside the node\");", replace: "", needsNative: true },
  { name: "refused-chunk-rejects-early", rule: "refused-chunk-drops-one-batch", test: BATCHES, native: true },
  { name: "opacity-parent-unmarked", rule: "retained-equals-full", test: PIXELS, native: true },
  // R4 (D-64): faults in how the GPU draws, which the other picture rules share on both of their sides. Four run per commit.
  { name: "shader-edge-full-pixel", rule: "picture-equals-reference", test: REFERENCE, native: true },
  { name: "shader-glyph-half-texel", rule: "picture-equals-reference", test: REFERENCE, native: true },
  { name: "pipeline-alpha-twice", rule: "picture-equals-reference", test: REFERENCE, native: true },
  { name: "shader-one-level-dim", rule: "picture-equals-reference", test: REFERENCE, native: true },
  { name: "shader-border-fringe", rule: "picture-equals-reference", test: REFERENCE, native: true, nightly: true },
  { name: "shader-gradient-straight", rule: "picture-equals-reference", test: REFERENCE, native: true, nightly: true },
  { name: "shader-clip-radius-zero", rule: "picture-equals-reference", test: REFERENCE, native: true, nightly: true },
  { name: "shader-shadow-wide", rule: "picture-equals-reference", test: REFERENCE, native: true, nightly: true },
  { name: "readback-keeps-bgra", rule: "picture-equals-reference", test: REFERENCE, native: true, nightly: true },
  { name: "upload-first-glyph-twice", rule: "picture-equals-reference", test: REFERENCE, native: true, nightly: true },
  // R5: wrong numbers in what paint emits. Every rule that compares the engine with itself has them on both sides.
  { name: "paint-border-unscaled", rule: "instances-match-tree", test: TREE, native: true },
  { name: "paint-gradient-unmirrored", rule: "instances-match-tree", test: TREE, native: true },
  { name: "paint-shadow-axis-swapped", rule: "instances-match-tree", test: TREE, native: true },
  { name: "paint-clip-radius-of-above", rule: "instances-match-tree", test: TREE, native: true },
  // Phase 3 M1: text layout.
  { name: "wrap-off-by-one-cluster", rule: "wrap-fits", test: TEXT, native: true },
  { name: "line-drops-trailing-cluster", rule: "wrap-covers", test: TEXT, native: true },
  { name: "linebreak-ignores-mandatory", rule: "mandatory-breaks-hold", test: TEXT, native: true },
  { name: "bidi-skips-l2", rule: "bidi-levels-match-reference", test: TEXT, native: true },
  { name: "bidi-orders-paragraph", rule: "bidi-levels-match-reference", test: TEXT, native: true },
  { name: "rebreak-keeps-old-align", rule: "relayout-equals-fresh", test: TEXT, native: true },
  { name: "ref-keeps-old-style", rule: "relayout-equals-fresh", test: TEXT, native: true },
  { name: "line-cache-ignores-width", rule: "width-monotone", test: TEXT, native: true },
  { name: "measure-reads-last-width", rule: "measure-is-pure", test: TEXT, native: true },
  { name: "caret-mid-cluster", rule: "caret-on-boundary", test: TEXT, native: true },
  { name: "wasm-advance-rounds-down", rule: "layout-identical-across-hosts", test: TEXT, native: true },
  { name: "event-overflow-uncounted", rule: "overflow-counted", test: INPUT, native: true },
  { name: "timer-starves-frame", rule: "once-per-frame", test: TIMERS, native: true },
  // L1b: the service bridge, one kind of fault each.
  { name: "service-answers-twice", rule: "service-settles-once", test: SERVICES, native: true },
  { name: "service-cancel-leaves-promise", rule: "service-settles-once", test: SERVICES, file: "packages/solid/src/service.ts", find: '  call.reject(new ServiceError("cancelled", "the call was cancelled"));', replace: "", needsNative: true },
  { name: "service-answer-crosses-reload", rule: "service-own-session", test: SERVICES, native: true },
  { name: "service-swaps-ids", rule: "service-keeps-order", test: SERVICES, native: true },
  { name: "service-timeout-marks-next", rule: "service-busy-only-when-held", test: SERVICES, native: true },
  { name: "service-drops-at-close", rule: "service-writes-at-close", test: SERVICES, native: true },
  { name: "service-lost-wake", rule: "service-wakes", test: SERVICES, native: true },
  { name: "service-cancelled-runs", rule: "service-cancelled-never-runs", test: SERVICES, native: true },
  { name: "service-id-reused", rule: "service-ids-rise", test: SERVICES, native: true },
  { name: "service-counts-timeouts", rule: "service-counts", test: SERVICES, native: true },
  // Phase 3 M7: the edit model.
  { name: "delete-forward-off-by-one", rule: "edit-matches-model", test: EDIT, native: true },
  { name: "paste-keeps-newline-single-line", rule: "edit-matches-model", test: EDIT, native: true },
  { name: "undo-merges-across-paste", rule: "undo-redo-roundtrip", test: EDIT, native: true },
  { name: "max-length-counts-bytes", rule: "text-always-valid", test: EDIT, native: true },
  { name: "ime-preedit-leaks", rule: "composition-never-in-text", test: EDIT, native: true },
  { name: "echo-resets-caret", rule: "value-echo-is-noop", test: EDIT, native: true },
  { name: "value-stale-applied", rule: "stale-value-ignored", test: EDIT, native: true },
  { name: "app-write-raises-seq", rule: "app-write-lands", test: EDIT, native: true },
];

/** The source with the plant's patch applied if `path` is the plant's file; a patch that matches no text, or several places, throws. */
export function applyPlant(plant: SourcePlant, path: string, source: string): string {
  if (!path.replaceAll("\\", "/").endsWith(plant.file)) return source;
  const places = source.split(plant.find).length - 1;

  if (places !== 1) throw new Error(`plant ${plant.name}: "${plant.find}" is in ${plant.file} ${places} times, not once`);

  return source.replace(plant.find, () => plant.replace);
}

export function plantNamed(name: string): Plant {
  const plant = PLANTS.find((candidate) => candidate.name === name);

  if (plant === undefined) throw new Error(`SCX_PLANT_BUG=${name}: no such plant; they are ${PLANTS.map((candidate) => candidate.name).join(", ")}`);

  return plant;
}

/** The source plant a run names, or undefined when it names a native one or none. */
export function sourcePlantOf(name: string | undefined): SourcePlant | undefined {
  if (name === undefined || name === "") return undefined;

  // A deletion proof (tools/tear/replaced) names a native bug that only the old tests and the proof run know, not a plant of a commit's run.
  if (Bun.env["SCX_PLANT_PROOF"] === "1" && !PLANTS.some((candidate) => candidate.name === name)) return undefined;

  const plant = plantNamed(name);

  return isNative(plant) ? undefined : plant;
}
