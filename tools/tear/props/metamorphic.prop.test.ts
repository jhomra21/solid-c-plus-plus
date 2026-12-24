/**
 * Rules: [translate-invariant], [wrap-invariant], [invisible-changes-nothing] and [disjoint-order-free] (D-63, T2, added scope after
 * Rune's renderer tests): the engine against itself, with no oracle. The failure list is the "metamorphic" table of tools/tear/README.md,
 * written before this file's code. Every picture is a cold snapshot of the one process the case runs in, compared byte for byte,
 * except the moved pixels of translate-invariant (MOVED_CAP, D-64). A failure says the largest channel difference, where it is and
 * the count of pixels over the cap, never an average.
 *
 * The scenes are built here from a few generated numbers (a clipped, filled box with a nested box and a Text, put by absolute
 * position), not drawn from the app generator: these rules need to know where a footprint is, which a random tree does not say.
 */

import { gen, property, registerProfile } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { afterAll, expect } from "bun:test";

import { killStrays } from "../hosts/native.ts";
import { compare, compareMoved, compareOutside, describeDelta, shotsOf } from "../hosts/shots.ts";
import { failure, NATIVE_HERE, SEED, TIMEOUT_MS } from "./support.ts";

import type { AppSpec, NodeSpec, StyleEntry } from "../gen/spec.ts";
import type { RawEdit } from "../gen/edits.ts";
import type { Shot } from "../hosts/shots.ts";

/** 12 cases a rule: a case is one process and a few snapshots (about a second in the debug build). */
registerProfile("metamorphic", { maxRuns: 12, maxShrinkTrials: 60, slowCaseMs: null, totalGenerationTimeoutMs: TIMEOUT_MS }, "pr");

const seen = { cases: 0, drawn: 0 };

const BOX = gen.record({
  w: gen.int({ min: 24, max: 70 }),
  h: gen.int({ min: 20, max: 56 }),
  fill: gen.int({ min: 0, max: 5 }),
  letter: gen.constantFrom("W", "M", "H", "i"),
  radius: gen.int({ min: 0, max: 8 }),
  inner: gen.bool(),
  label: gen.bool(),
  other: gen.bool(),
});

type Box = { readonly w: number; readonly h: number; readonly fill: number; readonly letter: string; readonly radius: number; readonly inner: boolean; readonly label: boolean; readonly other: boolean };

const FILLS = ["#d03030", "#30a040", "#3050d0", "#c0a020", "#a030c0", "#20a0b0"];

function absolute(left: number, top: number): StyleEntry[] {
  return [{ key: "positionType", value: "absolute" }, { key: "left", value: left }, { key: "top", value: top }];
}

/** A clipped, filled, rounded box at (left, top) with, if asked, a nested box and a Text inside it; appended after the nodes in `into`. */
function addBox(into: NodeSpec[], parent: number, left: number, top: number, box: Box, extra: readonly StyleEntry[] = []): void {
  const at = into.length;
  const fill = (shift: number): StyleEntry => ({ key: "fill", value: FILLS[(box.fill + shift) % FILLS.length] ?? "#d03030" });

  into.push({ parent, kind: "View", style: [...absolute(left, top), { key: "width", value: box.w }, { key: "height", value: box.h }, fill(0), { key: "radius", value: box.radius }, { key: "clip", value: true }, ...extra] });

  if (box.inner) into.push({ parent: at, kind: "View", style: [...absolute(3, 3), { key: "width", value: Math.floor(box.w / 2) }, { key: "height", value: Math.floor(box.h / 2) }, fill(2)] });

  if (box.label) into.push({ parent: at, kind: "Text", text: box.letter.repeat(4), style: [...absolute(2, Math.floor(box.h / 2)), { key: "textColor", value: "#ffffff" }] });
}

const ROOT: NodeSpec = { parent: -1, kind: "View", style: [] };

function styleEdit(path: number, entry: StyleEntry): RawEdit {
  return { op: "style", a: path, b: 0, c: 0, entry, flag: true };
}

/** The share of a picture's pixels that are not the corner's colour, for the non-blank count. */
function drawsSomething(shot: Shot): boolean {
  const corner = shot.rgba.subarray(shot.rgba.length - 4);

  for (let at = 0; at + 3 < shot.rgba.length; at += 4) {
    if (corner.some((value, channel) => value !== shot.rgba[at + channel])) return true;
  }

  return false;
}

async function shots(rule: string, spec: AppSpec, only: readonly number[]): Promise<readonly Shot[] | undefined> {
  if (!NATIVE_HERE) return undefined;

  try {
    const taken = await shotsOf(spec, only);

    seen.cases += 1;

    if (taken[0] !== undefined && drawsSomething(taken[0])) seen.drawn += 1;

    return taken;
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);

    // A machine with no GPU adapter cannot take a snapshot: a skip, not a failure of the engine.
    if (message.includes("no GPU adapter")) return undefined;

    throw failure(rule, spec, message);
  }
}

const STATIC: Box = { w: 60, h: 40, fill: 3, letter: "O", radius: 4, inner: true, label: true, other: false };

/**
 * A subtree moved by a whole number of logical pixels (a position offset, or a translate on its root) is the same pixels moved by that
 * amount, within MOVED_CAP per channel and no pixel over it (D-64), and nothing else changes. The scene keeps the box in the left 190 pixels and a static box in the right part, so the two
 * footprints and the static box never meet.
 */
propTest(
  "translate-invariant",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "metamorphic" },
  property(gen.record({ box: BOX, x: gen.int({ min: 0, max: 120 }), y: gen.int({ min: 0, max: 140 }), x2: gen.int({ min: 0, max: 120 }), y2: gen.int({ min: 0, max: 140 }), mode: gen.constantFrom("position", "translate") }), async ({ box, x, y, x2, y2, mode }) => {
    const nodes: NodeSpec[] = [ROOT];

    addBox(nodes, 0, x, y, box);

    if (box.other) addBox(nodes, 0, 200, 20, STATIC);
    const [dx, dy] = [x2 - x, y2 - y];

    const edits: RawEdit[] = mode === "position" ? [styleEdit(1, { key: "left", value: x2 }), styleEdit(1, { key: "top", value: y2 })] : [styleEdit(1, { key: "translateX", value: dx }), styleEdit(1, { key: "translateY", value: dy })];
    const spec: AppSpec = { nodes, edits };
    const taken = await shots("translate-invariant", spec, [0, 2]);
    const [before, after] = taken ?? [];

    if (before === undefined || after === undefined) return;
    const moved = compareMoved(before, after, { x, y, w: box.w, h: box.h }, dx, dy);

    if (moved.differing > 0) throw failure("translate-invariant", spec, "moving the subtree by (" + String(dx) + ", " + String(dy) + ") by " + mode + " is not the same pixels moved: " + describeDelta(moved));
    const outside = compareOutside(before, after, [{ x, y, w: box.w, h: box.h }, { x: x2, y: y2, w: box.w, h: box.h }]);

    if (outside.differing > 0) throw failure("translate-invariant", spec, "pixels outside both footprints changed: " + describeDelta(outside));

    if (mode === "translate" && before.boxes.join("|") !== after.boxes.join("|")) throw failure("translate-invariant", spec, "a translate moved a layout box");
  }),
);

/** The boxes of the tree, as text; with `skip`, without the box at that place of the dump (the wrapper: the root's first child, so the second box). */
function boxText(shot: Shot, skip?: number): string {
  return shot.boxes.filter((_entry, at) => at !== skip).map((entry) => entry.box).join("|");
}

/**
 * A wrapper View with no style around a node, or opacity 1 on it, changes no pixel and no box of the wrapped subtree. The wrapped box is
 * absolute and the first child of the root, the wrapper is put first and is the first flow child, so it sits at the root's origin
 * and has no size: nothing of layout can differ.
 */
propTest(
  "wrap-invariant",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "metamorphic" },
  property(gen.record({ box: BOX, x: gen.int({ min: 0, max: 120 }), y: gen.int({ min: 0, max: 140 }), how: gen.constantFrom("wrapper", "opacity") }), async ({ box, x, y, how }) => {
    const nodes: NodeSpec[] = [ROOT];

    addBox(nodes, 0, x, y, box);

    if (box.other) addBox(nodes, 0, 200, 20, STATIC);

    // The wrapper is inserted first under the root, then the box (the second of the root's descendants) is moved into it.
    const edits: RawEdit[] = how === "wrapper" ? [{ op: "insert", a: 0, b: 0, c: 0, node: { kind: "View", style: [] } }, { op: "move", a: 1, b: 1, c: 0 }] : [styleEdit(1, { key: "opacity", value: 1 })];
    const spec: AppSpec = { nodes, edits };
    const taken = await shots("wrap-invariant", spec, [0, edits.length]);
    const [before, after] = taken ?? [];

    if (before === undefined || after === undefined) return;
    const delta = compare(before, after);

    if (delta.differing > 0) throw failure("wrap-invariant", spec, (how === "wrapper" ? "a style-less wrapper" : "opacity 1") + " changed the picture: " + describeDelta(delta));
    const was = boxText(before);
    const is = boxText(after, how === "wrapper" ? 1 : undefined);

    if (was !== is) throw failure("wrap-invariant", spec, "the wrapped boxes are not the boxes they were: " + was + " against " + is);
  }),
);

/**
 * A node with opacity 0, a node with no size, and a clip as big as the viewport change no pixel. The app is a stage of exactly the
 * viewport's size holding the boxes; the added nodes are absolute, put last under the root so they would paint on top.
 */
propTest(
  "invisible-changes-nothing",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "metamorphic" },
  property(gen.record({ box: BOX, x: gen.int({ min: 0, max: 120 }), y: gen.int({ min: 0, max: 140 }), left: gen.int({ min: 0, max: 200 }), top: gen.int({ min: 0, max: 120 }) }), async ({ box, x, y, left, top }) => {
    const nodes: NodeSpec[] = [ROOT, { parent: 0, kind: "View", style: [...absolute(0, 0), { key: "width", value: 320 }, { key: "height", value: 200 }] }];

    addBox(nodes, 1, x, y, box);

    if (box.other) addBox(nodes, 1, 200, 20, STATIC);

    const faint: StyleEntry[] = [...absolute(left, top), { key: "width", value: 100 }, { key: "height", value: 80 }, { key: "fill", value: "#ff00ff" }, { key: "opacity", value: 0 }];
    const empty: StyleEntry[] = [...absolute(left, top), { key: "width", value: 0 }, { key: "height", value: 0 }, { key: "fill", value: "#ff00ff" }];

    const edits: RawEdit[] = [
      { op: "insert", a: 0, b: 1, c: 0, node: { kind: "View", style: faint } },
      { op: "insert", a: 0, b: 2, c: 0, node: { kind: "View", style: empty } },
      styleEdit(1, { key: "clip", value: true }),
    ];

    const spec: AppSpec = { nodes, edits };
    const taken = await shots("invisible-changes-nothing", spec, [0, 1, 2, 3]);
    const [base, ...others] = taken ?? [];

    if (base === undefined || others.length < 3) return;
    const names = ["a node with opacity 0", "a node with no size", "a clip as big as the viewport"];

    for (const [at, other] of others.entries()) {
      const delta = compare(base, other);

      if (delta.differing > 0) throw failure("invisible-changes-nothing", spec, (names[at] ?? "an edit") + " changed the picture: " + describeDelta(delta));
    }
  }),
);

/** Cells of 80 x 66 in a 4 x 3 grid: boxes in different cells cannot overlap. */
const CELLS = gen.array(gen.int({ min: 0, max: 11 }), { minLength: 3, maxLength: 8 });

function distinct(cells: readonly number[]): readonly number[] {
  const chosen = [...new Set(cells)];

  for (let cell = 0; chosen.length < 3; cell += 1) if (!chosen.includes(cell)) chosen.push(cell);

  return chosen;
}

/**
 * Reordering siblings whose boxes do not overlap, all absolute, changes no pixel. Each box is a clipped cell of its own place in a grid,
 * so what is inside it cannot leave it; the reorders are a rotation and a reversal of at least three children, so the order differs.
 */
propTest(
  "disjoint-order-free",
  { seed: SEED, timeout: TIMEOUT_MS, profile: "metamorphic" },
  property(gen.record({ cells: CELLS, box: BOX, offset: gen.int({ min: 0, max: 5 }) }), async ({ cells, box, offset }) => {
    const nodes: NodeSpec[] = [ROOT];

    for (const [at, cell] of distinct(cells).entries()) {
      const cell_box: Box = { ...box, fill: box.fill + at, w: Math.min(box.w, 74 - offset), h: Math.min(box.h, 60 - offset), letter: box.letter };

      addBox(nodes, 0, (cell % 4) * 80 + offset, Math.floor(cell / 4) * 66 + offset, cell_box);
    }

    const edits: RawEdit[] = [{ op: "reorder", a: 0, b: 0, c: 0 }, { op: "reorder", a: 0, b: 0, c: 1 }];
    const spec: AppSpec = { nodes, edits };
    const taken = await shots("disjoint-order-free", spec, [0, 1, 2]);
    const [base, ...others] = taken ?? [];

    if (base === undefined || others.length < 2) return;

    for (const [at, other] of others.entries()) {
      const delta = compare(base, other);

      if (delta.differing > 0) throw failure("disjoint-order-free", spec, (at === 0 ? "rotating" : "reversing") + " the order of boxes that do not overlap changed the picture: " + describeDelta(delta));
    }
  }),
);

afterAll(() => {
  console.log("metamorphic rules: " + (NATIVE_HERE ? "" : "SKIPPED, no native build; ") + String(seen.drawn) + " of " + String(seen.cases) + " cases drew something");

  if (seen.cases >= 20) expect(seen.drawn / seen.cases, "share of cases with a picture that is not blank").toBeGreaterThanOrEqual(0.8);
  expect(killStrays()).toEqual([]);
});
