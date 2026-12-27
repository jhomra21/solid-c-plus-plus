import type { SourcePlant } from "../plants/plants.ts";

/**
 * The deletion proofs of tear T5 (D-63 Q4): for each failure-list row that plans/tear-adoption-design.md section 7 classes as a rule, a
 * planted bug of the row's kind, the old test run on it, and the tear rule run on it (run.ts here does both and keeps the evidence).
 * A C++ plant is compiled into the debug build (SCX_PLANTED_BUGS) and chosen with SCX_PLANT_BUG; a TypeScript plant is a source patch
 * that run.ts writes to the file for the length of the run and restores. Neither exists in a release build, and none of the plants here
 * is run by the per-commit steps.
 */

/** A bug that is compiled in (engine/core/include/scx/core/planted.h) or a patch of one TypeScript file. */
export type ProofPlant = { readonly name: string; readonly patch?: SourcePlant };

/** "caught now": tear reaches the bug since T5 part 3; deleting the old row was not judged (D-65 keeps every old test). */
export type Verdict = "can go" | "caught now" | "keep" | "unclear";

export type Proof = {
  /** Short name of the proof, the file name of its evidence. */
  readonly id: string;
  /** The old test file (under tools/e2e) and a regular expression for the titles of its rows that this proof is about. */
  readonly old: { readonly file: string; readonly rows: string; readonly pattern: string };
  /** What the rows guard, in a few words. */
  readonly guards: string;
  /** The tear rule: a property test's title (a file under tools/tear/props) or a model's assertion (a file under tools/tear/models). */
  readonly tear: { readonly test: string; readonly rule: string };
  readonly plant: ProofPlant;
  readonly verdict: Verdict;
  readonly reason: string;
};

const MOUNT = "tools/tear/props/mount.prop.test.ts";
const EDITS = "tools/tear/props/edits.prop.test.ts";
const OP_WRITER = "packages/solid/src/op-writer.ts";
const UTF8 = "packages/solid/src/utf8.ts";

/** A TypeScript plant: a patch of one file, caught (or not) by the tear rule `rule` of `test`. */
function patch(name: string, file: string, find: string, replace: string, rule: string, test: string): ProofPlant {
  return { name, patch: { name, rule, test, file, find, replace } };
}

const WRITER = "solid-writer.test.ts";

export const PROOFS: readonly Proof[] = [
  {
    id: "writer-word-count",
    old: { file: WRITER, rows: "[word-count]", pattern: "\\[word-count\\]" },
    guards: "an op longer than the common ones is written with a wrong word count",
    tear: { test: MOUNT, rule: "valid-never-fails" },
    plant: patch("op-longer-than-8-words-miscounted", OP_WRITER, "this.words[cursor] = ((wordCount << OPCODE_BITS) | opcode) >>> 0;", "this.words[cursor] = (((wordCount > 8 ? wordCount + 1 : wordCount) << OPCODE_BITS) | opcode) >>> 0;", "valid-never-fails", MOUNT),
    verdict: "can go",
    reason: "A 9+-word op with a wrong word count makes the decoder refuse the batch: valid-never-fails fails with zero_word_count and replays.",
  },
  {
    id: "writer-float-bits",
    old: { file: WRITER, rows: "[float-bits]", pattern: "\\[float-bits\\]" },
    guards: "a number arrives as the same float",
    tear: { test: EDITS, rule: "backends-agree-cpp" },
    plant: patch("float-low-bit-flipped", OP_WRITER, "return scratchBits[0] ?? 0;", "return (scratchBits[0] ?? 0) ^ 1;", "backends-agree-cpp", EDITS),
    verdict: "keep",
    reason: "Old row fails; tear only fails through backends-agree-cpp with a different symptom (scx-gen refused the spec). Every mount backend shares one writer, so valid-never-fails/backends-agree cannot see a flipped bit. Lost: float bit-exactness.",
  },
  {
    id: "writer-utf8",
    old: { file: WRITER, rows: "[utf8-strings]", pattern: "\\[utf8-strings\\]" },
    guards: "four-byte characters arrive intact",
    tear: { test: MOUNT, rule: "valid-never-fails" },
    plant: patch("four-byte-written-as-three", UTF8, "return codePoint < 0x10000 ? 3 : 4;", "return 3;", "valid-never-fails", MOUNT),
    verdict: "keep",
    reason: "Four-byte case is caught (valid-never-fails, bad_utf8, replays), but the row also holds the lone-surrogate case (see writer-utf8-surrogate), which only the C++-builder comparison sees, with a different symptom. Keep the row; the 4-byte part alone could go.",
  },
  {
    id: "writer-chunk-flush",
    old: { file: WRITER, rows: "[chunk-flush]", pattern: "\\[chunk-flush\\]" },
    guards: "the op that causes a flush is written after it",
    tear: { test: "tools/tear/props/batches.prop.test.ts", rule: "small-buffer-equals-default" },
    plant: patch("op-after-flush-dropped", OP_WRITER, "    this.ensureViews();\n\n    if (this.fits(wordCount, stringBytes)) return true;", "    this.ensureViews();\n\n    if (this.fits(wordCount, stringBytes)) return false;", "small-buffer-equals-default", "tools/tear/props/batches.prop.test.ts"),
    verdict: "caught now",
    reason: "small-buffer-equals-default fails (unknown_id on insert, 3 nodes); the clean run passes and the token replays.",
  },
  {
    id: "writer-id-reuse",
    old: { file: WRITER, rows: "[id-reuse]", pattern: "\\[id-reuse\\] a released slot" },
    guards: "a released id comes back one generation up",
    tear: { test: EDITS, rule: "edits-equal-fresh" },
    plant: patch("id-reused-same-generation", OP_WRITER, "this.free.push(makeId(idIndex(id), idGeneration(id) + 1));", "this.free.push(id);", "edits-equal-fresh", EDITS),
    verdict: "can go",
    reason: "edits-equal-fresh fails (the reused id is refused; the report is the native side's scxNextEdit error) and the token replays. The first pass did not replay because two WebAssembly runs overlapped, fixed in hosts/wasm.ts and hosts/observe.ts.",
  },
  {
    id: "writer-frame-seq",
    old: { file: WRITER, rows: "[frame-seq]", pattern: "\\[frame-seq\\]" },
    guards: "frame numbers rise by one per commit",
    tear: { test: EDITS, rule: "edits-equal-fresh" },
    plant: patch("frame-seq-jumps-by-two", OP_WRITER, "const seq = this.frameSeq + 1;", "const seq = this.frameSeq + 2;", "edits-equal-fresh", EDITS),
    verdict: "keep",
    reason: "Tear exit 0, by decision: the engine only asks that frame numbers rise, and a rule that expects steps of one would copy the writer.",
  },
  {
    id: "writer-overflow",
    old: { file: WRITER, rows: "[overflow]", pattern: "\\[overflow\\]" },
    guards: "an op that cannot fit sets the error and flushes nothing",
    tear: { test: "tools/tear/props/batches.prop.test.ts", rule: "dropped-batch-applies-nothing" },
    plant: patch("oversized-op-skipped-silently", OP_WRITER, "      this.failure = \"overflow\";\n\n      return false;\n    }\n\n    const hasOps", "      return false;\n    }\n\n    const hasOps", "dropped-batch-applies-nothing", "tools/tear/props/batches.prop.test.ts"),
    verdict: "caught now",
    reason: "dropped-batch-applies-nothing fails (no overflow reported, 4 nodes); the clean run passes and the token replays. The first plant of this row became harmless once a dropped batch also dropped its flushed chunks, so the plant is new.",
  },
  {
    id: "writer-prop-kind",
    old: { file: WRITER, rows: "[prop-kind]", pattern: "\\[prop-kind\\]" },
    guards: "a prop is written with the op of its kind",
    tear: { test: "tools/tear/props/call-site.prop.test.ts", rule: "valid-writes-apply" },
    plant: patch("color-written-as-u32", "packages/solid/src/props.ts", "writer.setColor(id, info.id, colorBits(value, info.name));", "writer.setU32(id, info.id, colorBits(value, info.name));", "valid-writes-apply", "tools/tear/props/call-site.prop.test.ts"),
    verdict: "can go",
    reason: "The wrong op for a prop is refused by the decoder: valid-writes-apply fails (prop_type_mismatch) and replays.",
  },
  {
    id: "writer-cycle",
    old: { file: WRITER, rows: "[cycle]", pattern: "\\[cycle\\]" },
    guards: "inserting a node into itself or its descendant throws before any op",
    tear: { test: EDITS, rule: "edits-equal-fresh" },
    plant: patch("cycle-check-removed", "packages/solid/src/renderer.ts", 'if (isDescendantOf(parent, node)) throw new Error("insertNode: the parent is inside the node");', "", "edits-equal-fresh", EDITS),
    verdict: "caught now",
    reason: "edits-equal-fresh fails (the insert was accepted, 1 node); the clean run passes and the token replays.",
  },
  {
    id: "writer-anchor",
    old: { file: WRITER, rows: "[anchor]", pattern: "\\[anchor\\]" },
    guards: "an anchor that is not a child of the parent throws",
    tear: { test: EDITS, rule: "edits-equal-fresh" },
    plant: patch("anchor-check-removed", "packages/solid/src/renderer.ts", "if (anchor !== undefined && anchor.parent !== parent) {", "if (false) {", "edits-equal-fresh", EDITS),
    verdict: "caught now",
    reason: "edits-equal-fresh fails (the insert was accepted, 1 node); the clean run passes and the token replays.",
  },
  {
    id: "writer-dead-node",
    old: { file: WRITER, rows: "[dead-node]", pattern: "\\[dead-node\\]" },
    guards: "a removed node cannot be inserted again",
    tear: { test: EDITS, rule: "edits-equal-fresh" },
    plant: patch("dead-node-check-removed", "packages/solid/src/renderer.ts", 'if (!node.alive) throw new Error("insertNode: the node was removed and its ids are gone");', "", "edits-equal-fresh", EDITS),
    verdict: "caught now",
    reason: "edits-equal-fresh fails (the insert was accepted, 2 nodes); the clean run passes and the token replays.",
  },
  {
    id: "writer-virtual-marker",
    old: { file: WRITER, rows: "[virtual-marker]", pattern: "\\[virtual-marker\\]" },
    guards: "a marker is never sent to the engine",
    tear: { test: MOUNT, rule: "valid-never-fails" },
    plant: patch("marker-sent-to-engine", "packages/solid/src/renderer.ts", 'if (node.kind === "marker") return;\n  const before', "const before", "valid-never-fails", MOUNT),
    verdict: "caught now",
    reason: "valid-never-fails fails (invalid_id on insert, 1 node); the clean run passes and the token replays.",
  },
  {
    id: "writer-utf8-surrogate",
    old: { file: WRITER, rows: "[utf8-strings]", pattern: "\\[utf8-strings\\]" },
    guards: "a lone surrogate becomes U+FFFD",
    tear: { test: EDITS, rule: "backends-agree-cpp" },
    plant: patch("lone-high-surrogate-as-question-mark", UTF8, "if (!isLow(next)) return [REPLACEMENT, 1];", "if (!isLow(next)) return [0x3f, 1];", "backends-agree-cpp", EDITS),
    verdict: "keep",
    reason: "Mount rules exit 0; only backends-agree-cpp fails (tree differs from the C++ builder), at the whole-tree level, not the byte. Replay not verified for this symptom.",
  },
  {
    id: "damage-opacity-parent",
    old: { file: "damage.test.ts", rows: "\\[opacity-parent\\]", pattern: "\\[opacity-parent\\]" },
    guards: "a parent's opacity change damages its unchanged child",
    tear: { test: "tools/tear/props/pixels.prop.test.ts", rule: "retained-equals-full" },
    plant: { name: "opacity-parent-unmarked" },
    verdict: "caught now",
    reason: "retained-equals-full fails (damage check, 3 nodes); the clean run passes and the token replays.",
  },
  {
    id: "damage-radius-clip",
    old: { file: "damage.test.ts", rows: "\\[radius-clip\\]", pattern: "\\[radius-clip\\]" },
    guards: "a radius under a clip damages the cut corners",
    tear: { test: "tools/tear/props/pixels.prop.test.ts", rule: "retained-equals-full" },
    plant: { name: "radius-clip-unmarked" },
    verdict: "caught now",
    reason: "retained-equals-full fails (damage check, 3 nodes); the clean run passes and the token replays.",
  },
  {
    id: "damage-layout-shift",
    old: { file: "damage.test.ts", rows: "\\[layout-shift\\]", pattern: "\\[layout-shift\\]" },
    guards: "a layout shift damages a node no op touched",
    tear: { test: "tools/tear/props/pixels.prop.test.ts", rule: "retained-equals-full" },
    plant: { name: "layout-shift-unmarked" },
    verdict: "can go",
    reason: "Old [layout-shift] fails; retained-equals-full fails with \"an instance outside the marked ranges changed\" and the token replays. Same kind of symptom (damage check). Only this row; the file keeps its other rows.",
  },
  {
    id: "damage-insert",
    old: { file: "damage.test.ts", rows: "\\[(slot-reuse|reparent|two-changes)\\]", pattern: "\\[(slot-reuse|reparent|two-changes)\\]" },
    guards: "an inserted or moved node damages its place",
    tear: { test: "tools/tear/props/pixels.prop.test.ts", rule: "retained-equals-full" },
    plant: { name: "insert-unmarked" },
    verdict: "caught now",
    reason: "The plant changed nothing before; it now drops the mark of a move. One of the three old rows fails, and retained-equals-full fails (damage check, 4 nodes); the clean run passes and the token replays.",
  },
  {
    id: "damage-text-node-swap",
    old: { file: "damage.test.ts", rows: "\\[text-node-swap\\]", pattern: "\\[text-node-swap\\]" },
    guards: "a swapped text node damages the element's glyphs",
    tear: { test: "tools/tear/props/pixels.prop.test.ts", rule: "retained-equals-full" },
    plant: { name: "text-node-swap-unmarked" },
    verdict: "unclear",
    reason: "The old row does not catch the plant (0 of 1). retained-equals-full now does (damage check, 2 nodes); the clean run passes and the token replays.",
  },
  {
    id: "damage-mark-cap",
    old: { file: "damage.test.ts", rows: "\\[(cap|mass-change)\\]", pattern: "\\[(cap|mass-change)\\]" },
    guards: "more marks than the cap fall back to the full compare",
    tear: { test: "tools/tear/props/pixels.prop.test.ts", rule: "retained-equals-full" },
    plant: { name: "mark-cap-drops-marks" },
    verdict: "unclear",
    reason: "The old rows do not catch the plant (0 of 2). retained-equals-full now does (damage check, 1042 nodes, as the cap is 1024 marks); the clean run passes and the token replays.",
  },
  {
    id: "damage-bounds",
    old: { file: "damage.test.ts", rows: "\\[(live-culled|culled-in)\\]", pattern: "\\[(live-culled|culled-in)\\]" },
    guards: "a node whose bounds change is damaged where it arrives",
    tear: { test: "tools/tear/props/pixels.prop.test.ts", rule: "retained-equals-full" },
    plant: { name: "bounds-not-invalidated" },
    verdict: "caught now",
    reason: "retained-equals-full fails (culling off changes the picture, 3 nodes); the clean run passes and the token replays.",
  },
  {
    id: "events-buffer-full",
    old: { file: "events.test.ts", rows: "\\[buffer-full\\]", pattern: "\\[buffer-full\\]" },
    guards: "records past the buffer are counted",
    tear: { test: "tools/tear/models/input.tear.ts", rule: "overflow-counted" },
    plant: { name: "event-overflow-uncounted" },
    verdict: "caught now",
    reason: "overflow-counted fails (1030 taps, 1024 presses, 0 counted as dropped); the clean run passes and the token replays. Native host only: the web host does not report dropped events.",
  },
  {
    id: "timers-starve",
    old: { file: "timers.test.ts", rows: "\\[timer-starve\\]", pattern: "\\[timer-starve\\]" },
    guards: "a zero-delay interval runs once per frame",
    tear: { test: "tools/tear/models/timers.tear.ts", rule: "once-per-frame" },
    plant: { name: "timer-starves-frame" },
    verdict: "caught now",
    reason: "once-per-frame fails (a zero-delay interval ran twice in one frame); the clean run passes and the token replays.",
  },
  {
    id: "timers-huge-delay",
    old: { file: "timers.test.ts", rows: "\\[timer-bad-args\\]", pattern: "\\[timer-bad-args\\]" },
    guards: "a huge delay is clamped",
    tear: { test: "tools/tear/models/timers.tear.ts", rule: "nothing-overdue" },
    plant: { name: "timer-huge-delay-unclamped" },
    verdict: "caught now",
    reason: "nothing-overdue fails (a delay of 2^40 ms was left unrun); the clean run passes and the token replays.",
  },
  {
    id: "dev-same-size",
    old: { file: "dev.test.ts", rows: "\\[same-size-saves\\]", pattern: "\\[same-size-saves\\]" },
    guards: "equal-length rewrites still reload",
    tear: { test: "tools/tear/models/reload.tear.ts", rule: "reload-leaves-nothing" },
    plant: { name: "stamp-ignores-mtime" },
    verdict: "can go",
    reason: "Old [same-size-saves] fails (30.7 s for the process); reload-leaves-nothing fails ([tree-equals-fresh], an equal-size save reported \"unchanged\") in 6.2 s and replays.",
  },
  {
    id: "dev-bundle-missing",
    old: { file: "dev.test.ts", rows: "\\[bundle-missing\\]", pattern: "\\[bundle-missing\\]" },
    guards: "a missing bundle changes nothing",
    tear: { test: "tools/tear/models/reload.tear.ts", rule: "reload-leaves-nothing" },
    plant: { name: "missing-bundle-reloads" },
    verdict: "unclear",
    reason: "The old row does not catch the plant (0 of 1). reload-leaves-nothing now does (a gone bundle reported \"retry\"); the clean run passes and the token replays.",
  },
];
