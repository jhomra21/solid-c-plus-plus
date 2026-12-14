/**
 * End-to-end test of damage tracking (D-57 Q2, Phase 1 M5): per frame the engine computes the union of what changed, in device pixels,
 * reports it (trace, perf.json) and skips a frame whose damage is empty. Frames are still drawn whole.
 *
 * Ways this can fail, written before the code (D-18), and the case that catches each. The first part runs scx-ops-replay --damage,
 * which paints after every record and prints the damage against the picture before it (no GPU is involved, so it runs everywhere);
 * the second part runs the real apps.
 *
 *  1. The first frame has no previous one -> the whole viewport is damaged [first-frame].
 *  2. A change that draws nothing different (a prop set to the value it has, a live slot written with its own value) damages
 *     something -> the frame would be drawn for nothing [same-value], [live-same].
 *  3. A prop change damages too little or too much [prop-change] (the box and not more than 2 px around it).
 *  4. MISSED DAMAGE from a live slot: the slot moves a node, and the old and the new place both must be damaged [live-slot].
 *  5. MISSED DAMAGE from a transformed child: the parent's translate or scale moves a child that has no change of its own [transformed-child].
 *  6. MISSED DAMAGE from a clip change: switching a clip off lets a child's overflow appear (and on, makes it vanish) [clip-on] [clip-off].
 *  7. MISSED DAMAGE from removal: the removed node's old place must be damaged, children included [removal].
 *  8. Damage outside the viewport: a box that sticks out is cut to the viewport, a box wholly outside damages nothing [outside] [sticks-out].
 *  9. Damage that does not include a shadow's reach: a shadow's blur reaches 3 sigma past its box (a CSS blur radius is two sigma)
 *     [shadow-reach].
 * 10. A draw-order change with no prop change (a node removed and inserted last) damages the overlap [reorder].
 * 11. Rounding at a fractional device scale: the rect is rounded outward, never inward [scale-1.5] [scale-2].
 * 12. Text: a changed word damages its glyphs, inside its box, not the page [text].
 * 13. A value that is not a number must not make a degenerate or out-of-viewport rect [non-finite].
 * 14. A window that is idle presents nothing, and a batch that changes nothing visible draws nothing (D-40) [idle] [empty-skip].
 * 15. A scripted tap on hello reports the switch and the label, and not the page [hello-tap].
 * 16. The diff keeps its working table between frames, and a cell left from an earlier frame decides a later diff -> three reorders in a row, each
 *     with a different shortest edit script, damage what moved and no more [myers-repeat].
 *
 * Added with the marks and spans of incremental damage (plans/phase-1-m5-incremental-damage.md, section 3). Every case here runs
 * scx-ops-replay --damage-check, which fails the run (exit 1, the node named) when an instance outside the marked ranges changed, so a
 * missing mark is caught even where the rect looks right:
 * 17. MISSED MARK: a parent's opacity dims a child that has no change of its own (an inherited prop marks the subtree) [opacity-parent].
 * 18. MISSED MARK: a radius change under a clip changes the clip's corners for the descendants [radius-clip].
 * 19. MISSED MARK: layout moves a node no op touched (a sibling grew) [layout-shift].
 * 20. MISSED MARK: a destroyed node's slot is reused in the same batch by a node somewhere else [slot-reuse].
 * 21. MISSED MARK: a node moves to another parent, so its old and new span are far apart in draw order [reparent].
 * 22. MISSED MARK: a live-bound node is culled in one frame and drawn in the other [live-culled], and a node that a prop change brings
 *     into the window [culled-in].
 * 23. MISSED MARK: a rejected batch rolls back, and the marks made inside it are wrong [rollback].
 * 24. MISSED MARK: a text node is swapped inside a text element; the text node draws nothing, the element's glyphs change [text-node-swap].
 * 25. TOO MANY MARKS: one op that moves more than 1,024 nodes (a padding change on a long row) takes the full compare and still gives a
 *     correct rect [cap].
 *
 * Added with the incremental compare (section 4.4, 4.6). The replay prints "damageFull", the compare of every instance of both frames, next to
 * "damage", and the engine's own check fails the run when the two differ in emptiness or when the damage misses an instance that is in only one
 * frame:
 * 26. The incremental rect is not the full compare's when one change is all that happened -> every case below asserts damage equals damageFull
 *     (the same rect), except the ones that name more than one change, which assert damage lies inside damageFull and holds each change
 *     [two-changes].
 * 27. Two changes far apart pair wrongly: the runs of the two frames are matched by the instances between them, so a node inserted before
 *     one of them shifts every later pair -> an insert in front of a change in one batch still damages both places [two-changes].
 * 28. A run with no partner (a node that exists in one frame only) is missed [slot-reuse] [removal] [outside].
 * 30. The marks are collected and then ignored: every compare is the full one, and nothing is gained -> a one-prop change reports no full
 *     compare and compares only the changed instance of each frame [prop-change], and an idle frame compares nothing [same-value].
 * 31. BATCH REUSE (every case here batches each frame that has damage and the check verifies the batch: every instance in its slot, overlapping
 *     ones in tree order): a patched instance that grew past its kept bounds is drawn under what it now covers -> a node that grows past its first
 *     size is rebuilt, not patched [batch-grow], and one that shrinks or comes back inside the first size is patched [batch-patch].
 * 32. A frame that drew nothing leaves a batch of an older frame behind, and the next frame patches that -> a change after a frame with no damage
 *     is rebuilt [batch-stale].
 * 29. A frame whose marks cover most of it is still right: it takes the full compare [cap] [mass-change].
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ElementType, Prop } from "../../schema/generated/schema.ts";
import { find, readDump, runExecutable } from "./examples.ts";
import { liveRecord, nodeId, OpBatch } from "./ops.ts";
import { readTrace } from "./script-helpers.ts";

const ARTIFACT_DIR = join("artifacts", "e2e", "damage");
const TIMEOUT_MS = 60_000;
const VIEW = 200;
const PAGE = nodeId(2);
const RED_BOX = nodeId(3);
const BLUE_BOX = nodeId(4);
const KID = nodeId(5);
const SHADOW_BOX = nodeId(6);
const LABEL = nodeId(7);
const LABEL_TEXT = nodeId(8);
const LATE = nodeId(9);
const SLOT = 7;
const ABSOLUTE = 1;

type Rect = readonly [number, number, number, number];

type Line = { readonly op: string; readonly status?: string; readonly damage: Rect | null; readonly damageFull: Rect | null; readonly compare: { readonly full: boolean; readonly marked: number; readonly runs: number; readonly items: number; readonly batch: string } };

const WHOLE: Rect = [0, 0, VIEW, VIEW];

/** Where the boxes are, in points: red 20,20 40x40; blue 100,20 40x40 with a kid 60x20 at its top left; the shadow's box 60,100 40x40; the label 20,160. */
const RED: Rect = [20, 20, 40, 40];
const BLUE: Rect = [100, 20, 40, 40];
const KID_OVERFLOW: Rect = [140, 20, 20, 20];

function place(batch: OpBatch, id: number, x: number, y: number, width: number, height: number, color: number): OpBatch {
  return batch
    .setU32(id, Prop.positionType, ABSOLUTE)
    .setF32(id, Prop.left, x)
    .setF32(id, Prop.top, y)
    .setF32(id, Prop.width, width)
    .setF32(id, Prop.height, height)
    .setColor(id, Prop.fill, color);
}

/** The page every case starts from: frame 1. */
function baseline(withBinding = false): Buffer {
  let batch = new OpBatch().create(PAGE, ElementType.view).insert(1, PAGE);

  batch.setF32(PAGE, Prop.width, VIEW).setF32(PAGE, Prop.height, VIEW).setColor(PAGE, Prop.fill, 0x202020ff);
  batch = batch.create(RED_BOX, ElementType.view).insert(PAGE, RED_BOX);
  batch = place(batch, RED_BOX, 20, 20, 40, 40, 0xff0000ff);
  batch = batch.create(BLUE_BOX, ElementType.view).insert(PAGE, BLUE_BOX);
  batch = place(batch, BLUE_BOX, 100, 20, 40, 40, 0x0000ffff);
  batch = batch.create(KID, ElementType.view).insert(BLUE_BOX, KID);
  batch = place(batch, KID, 0, 0, 60, 20, 0x00ff00ff);
  batch = batch.create(SHADOW_BOX, ElementType.view).insert(PAGE, SHADOW_BOX);
  batch = place(batch, SHADOW_BOX, 60, 100, 40, 40, 0xffffffff);
  batch.setColor(SHADOW_BOX, Prop.shadowColor, 0x000000ff).setF32(SHADOW_BOX, Prop.shadowBlur, 20);
  batch = batch.create(LABEL, ElementType.text).createText(LABEL_TEXT, "hello").insert(LABEL, LABEL_TEXT).insert(PAGE, LABEL);
  batch.setU32(LABEL, Prop.positionType, ABSOLUTE).setF32(LABEL, Prop.left, 20).setF32(LABEL, Prop.top, 160).setColor(LABEL, Prop.textColor, 0xffffffff).setF32(LABEL, Prop.fontSize, 20);

  if (withBinding) batch.bindLive(BLUE_BOX, Prop.translateX, SLOT, 1, 0);

  return batch.commit(1).record();
}

function change(frame: number, edit: (batch: OpBatch) => OpBatch): Buffer {
  return edit(new OpBatch()).commit(frame).record();
}

/** `exact`: the incremental damage is the full compare's; false for a case with several changes, where it may be tighter. */
async function replay(name: string, records: readonly Buffer[], scale = 1, exact = true): Promise<Line[]> {
  mkdirSync(ARTIFACT_DIR, { recursive: true });
  const file = join(ARTIFACT_DIR, name + ".bin");

  writeFileSync(file, Buffer.concat(records));
  const run = await runExecutable("scx-ops-replay", ["--damage-check", "--size", String(VIEW) + "x" + String(VIEW), "--scale", String(scale), file]);

  writeFileSync(join(ARTIFACT_DIR, name + ".jsonl"), run.stdout);
  expect(run.code, run.stderr).toBe(0);

  // SAFETY: scx-ops-replay prints one JSON object per record with these fields.
  const lines = run.stdout.split(/\r?\n/u).filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as Line);

  for (const [at, line] of lines.entries()) {
    if (exact) expect(line.damage, "record " + String(at) + ": damage against damageFull").toEqual(line.damageFull);
    else expect(line.damage === null || contains(line.damageFull, line.damage), "record " + String(at) + ": damage " + JSON.stringify(line.damage) + " must lie inside " + JSON.stringify(line.damageFull)).toBe(true);
  }

  return lines;
}

/** The damage of the last record. */
async function lastDamage(name: string, records: readonly Buffer[], scale = 1, exact = true): Promise<Rect | null> {
  const lines = await replay(name, records, scale, exact);

  return lines.at(-1)?.damage ?? null;
}

function grow(rect: Rect, by: number): Rect {
  return [rect[0] - by, rect[1] - by, rect[2] + 2 * by, rect[3] + 2 * by];
}

function union(a: Rect, b: Rect): Rect {
  const left = Math.min(a[0], b[0]);
  const top = Math.min(a[1], b[1]);

  return [left, top, Math.max(a[0] + a[2], b[0] + b[2]) - left, Math.max(a[1] + a[3], b[1] + b[3]) - top];
}

function contains(outer: Rect | null, inner: Rect): boolean {
  if (outer === null) return false;

  return outer[0] <= inner[0] && outer[1] <= inner[1] && outer[0] + outer[2] >= inner[0] + inner[2] && outer[1] + outer[3] >= inner[1] + inner[3];
}

/** The damage must hold `needed` and stay inside `limit`: too little misses pixels, too much redraws for nothing. */
function expectBetween(damage: Rect | null, needed: Rect, limit: Rect): void {
  expect(contains(damage, needed), "damage " + JSON.stringify(damage) + " must contain " + JSON.stringify(needed)).toBe(true);
  expect(contains(limit, damage ?? [0, 0, 0, 0]), "damage " + JSON.stringify(damage) + " must stay inside " + JSON.stringify(limit)).toBe(true);
}

describe("damage from the tree (scx-ops-replay --damage)", () => {
  test("[first-frame] the first picture damages the whole viewport", async () => {
    expect(await lastDamage("first-frame", [baseline()])).toEqual(WHOLE);
  }, TIMEOUT_MS);

  test("[same-value] a prop set to its own value damages nothing", async () => {
    const lines = await replay("same-value", [baseline(), change(2, (batch) => batch.setColor(RED_BOX, Prop.fill, 0xff0000ff))]);

    expect(lines[1]?.damage).toBeNull();
    expect(lines[1]?.compare.full).toBe(false);
  }, TIMEOUT_MS);

  test("[same-value] a prop that draws nothing (a fill level on a box with its fill unchanged is drawn; a listen mask is not) damages nothing", async () => {
    expect(await lastDamage("listen", [baseline(), change(2, (batch) => batch.listen(RED_BOX, 32))])).toBeNull();
  }, TIMEOUT_MS);

  test("[prop-change] a new fill damages the box and little else", async () => {
    const lines = await replay("prop-change", [baseline(), change(2, (batch) => batch.setColor(RED_BOX, Prop.fill, 0x00ffffff))]);

    expectBetween(lines[1]?.damage ?? null, RED, grow(RED, 2));
    // [marks-used] the marks decide it: no full compare, and only the one instance of each frame is compared (the page's 8 are not).
    expect(lines[1]?.compare, "compare " + JSON.stringify(lines[1]?.compare)).toEqual({ full: false, marked: 1, runs: 2, items: 2, batch: "patched" });
    expect(lines[0]?.compare.full).toBe(true);
  }, TIMEOUT_MS);

  test("[live-slot] a live slot that moves a node damages its old and its new place, kids included", async () => {
    const lines = await replay("live-slot", [baseline(true), liveRecord(SLOT, 30), liveRecord(SLOT, 30)]);
    const both = union(union(BLUE, [130, 20, 40, 40]), union(KID_OVERFLOW, [160, 20, 20, 20]));

    expect(lines[0]?.damage).toEqual(WHOLE);
    // The kid is 60 wide at 100..160; moved by 30 it ends at 190.
    expectBetween(lines[1]?.damage ?? null, both, grow([100, 20, 90, 40], 2));
    // [live-same] the second write has the value the slot has.
    expect(lines[2]?.damage).toBeNull();
  }, TIMEOUT_MS);

  test("[transformed-child] a parent's translate moves a child that has no change of its own", async () => {
    const damage = await lastDamage("transformed-child-translate", [baseline(), change(2, (batch) => batch.setF32(BLUE_BOX, Prop.translateX, 25))]);
    const both = union(union(BLUE, [125, 20, 40, 40]), union(KID_OVERFLOW, [165, 20, 20, 20]));

    expectBetween(damage, both, grow(both, 2));
  }, TIMEOUT_MS);

  test("[transformed-child] a parent's scale grows its child past the parent's old box", async () => {
    const damage = await lastDamage("transformed-child-scale", [baseline(), change(2, (batch) => batch.setF32(BLUE_BOX, Prop.scale, 2))]);

    // Scale 2 about the middle of the 40x40 box at 100,20: it covers 80..160 by 0..80, and the 60 wide kid reaches 80..200.
    expectBetween(damage, [80, 0, 120, 80], grow([80, 0, 120, 80], 2));
  }, TIMEOUT_MS);

  test("[clip-on] a clip that cuts the kid's overflow damages the overflow", async () => {
    const damage = await lastDamage("clip-on", [baseline(), change(2, (batch) => batch.setU32(BLUE_BOX, Prop.clip, 1))]);

    // The kid is drawn as a different instance (clipped), so its whole old picture is redrawn.
    expectBetween(damage, KID_OVERFLOW, grow([100, 20, 60, 20], 2));
  }, TIMEOUT_MS);

  test("[clip-off] a clip that is taken away shows the overflow again", async () => {
    const records = [baseline(), change(2, (batch) => batch.setU32(BLUE_BOX, Prop.clip, 1)), change(3, (batch) => batch.setU32(BLUE_BOX, Prop.clip, 0))];
    const damage = await lastDamage("clip-off", records);

    expectBetween(damage, KID_OVERFLOW, grow([100, 20, 60, 20], 2));
  }, TIMEOUT_MS);

  test("[removal] a removed node damages its old place, kids included", async () => {
    const damage = await lastDamage("removal", [baseline(), change(2, (batch) => batch.remove(PAGE, BLUE_BOX).destroy(KID).destroy(BLUE_BOX))]);
    const old = union(BLUE, [100, 20, 60, 20]);

    expectBetween(damage, old, grow(old, 2));
  }, TIMEOUT_MS);

  test("[outside] a box wholly outside the viewport damages nothing", async () => {
    const add = change(2, (batch) => place(batch.create(LATE, ElementType.view).insert(PAGE, LATE), LATE, 300, 300, 40, 40, 0xffff00ff));

    expect(await lastDamage("outside", [baseline(), add])).toBeNull();
  }, TIMEOUT_MS);

  test("[sticks-out] a box that sticks out is cut to the viewport", async () => {
    const add = change(2, (batch) => place(batch.create(LATE, ElementType.view).insert(PAGE, LATE), LATE, 190, 190, 40, 40, 0xffff00ff));
    const damage = await lastDamage("sticks-out", [baseline(), add]);

    expectBetween(damage, [190, 190, 10, 10], WHOLE);
    expect(contains([188, 188, 12, 12], damage ?? WHOLE)).toBe(true);
  }, TIMEOUT_MS);

  test("[shadow-reach] a changed shadow damages its blur, three sigma past the box (sigma is half the CSS blur)", async () => {
    const damage = await lastDamage("shadow-reach", [baseline(), change(2, (batch) => batch.setColor(SHADOW_BOX, Prop.shadowColor, 0xff0000ff))]);
    const reach: Rect = [60 - 30, 100 - 30, 40 + 60, 40 + 60];

    expectBetween(damage, reach, grow(reach, 3));
  }, TIMEOUT_MS);

  test("[reorder] a node taken out and put back last damages where it overlaps the others", async () => {
    const records = [baseline(), change(2, (batch) => batch.remove(BLUE_BOX, KID).insert(PAGE, KID).setF32(KID, Prop.left, 100).setF32(KID, Prop.top, 20))];
    const damage = await lastDamage("reorder", records);

    expectBetween(damage, [100, 20, 60, 20], grow(union(BLUE, [100, 20, 60, 20]), 2));
  }, TIMEOUT_MS);

  test("[myers-repeat] reorders in a row each damage what moved, whatever the diff worked on before", async () => {
    const lift = (frame: number, id: number): Buffer => change(frame, (batch) => batch.remove(PAGE, id).insert(PAGE, id));
    const lines = await replay("myers-repeat", [baseline(), lift(2, RED_BOX), lift(3, BLUE_BOX), lift(4, RED_BOX), lift(5, SHADOW_BOX)]);
    const blue = union(BLUE, [100, 20, 60, 20]);
    const shadow: Rect = [60 - 30, 100 - 30, 40 + 60, 40 + 60];

    expectBetween(lines[1]?.damage ?? null, RED, grow(RED, 2));
    expectBetween(lines[2]?.damage ?? null, blue, grow(blue, 2));
    expectBetween(lines[3]?.damage ?? null, RED, grow(RED, 2));
    expectBetween(lines[4]?.damage ?? null, shadow, grow(shadow, 3));
  }, TIMEOUT_MS);

  test("[opacity-parent] a parent's opacity dims a child that has no change of its own", async () => {
    const damage = await lastDamage("opacity-parent", [baseline(), change(2, (batch) => batch.setF32(BLUE_BOX, Prop.opacity, 0.5))]);
    const both = union(BLUE, [100, 20, 60, 20]);

    expectBetween(damage, both, grow(both, 2));
  }, TIMEOUT_MS);

  test("[radius-clip] a radius under a clip changes the corners the descendants are cut by", async () => {
    const clipped = [baseline(), change(2, (batch) => batch.setU32(BLUE_BOX, Prop.clip, 1))];
    const damage = await lastDamage("radius-clip", [...clipped, change(3, (batch) => batch.setF32(BLUE_BOX, Prop.radius, 20))]);

    expectBetween(damage, BLUE, grow(BLUE, 2));
  }, TIMEOUT_MS);

  test("[layout-shift] a sibling that grows moves a node no op touched", async () => {
    const FLOW = nodeId(20);
    const FIRST = nodeId(21);
    const SECOND = nodeId(22);
    const first = new OpBatch().create(PAGE, ElementType.view).insert(1, PAGE).setF32(PAGE, Prop.width, VIEW).setF32(PAGE, Prop.height, VIEW);

    first.create(FLOW, ElementType.view).insert(PAGE, FLOW);

    for (const [id, color] of [[FIRST, 0xff0000ff], [SECOND, 0x0000ffff]] as const) {
      first.create(id, ElementType.view).insert(FLOW, id).setF32(id, Prop.width, 50).setF32(id, Prop.height, 20).setColor(id, Prop.fill, color);
    }

    const damage = await lastDamage("layout-shift", [first.commit(1).record(), change(2, (batch) => batch.setF32(FIRST, Prop.height, 40))]);

    // The second box moves from y 20 to y 40, and the first grows over its old place.
    expectBetween(damage, [0, 0, 50, 60], grow([0, 0, 50, 60], 2));
  }, TIMEOUT_MS);

  test("[slot-reuse] a slot freed and taken again in one batch damages the old node's place and the new node's", async () => {
    const REUSED = nodeId(5, 1);

    const records = [
      baseline(),
      change(2, (batch) => place(batch.destroy(KID).create(REUSED, ElementType.view).insert(PAGE, REUSED), REUSED, 120, 150, 30, 30, 0xffff00ff)),
    ];

    const damage = await lastDamage("slot-reuse", records);
    const both = union([100, 20, 60, 20], [120, 150, 30, 30]);

    expectBetween(damage, both, grow(both, 2));
  }, TIMEOUT_MS);

  test("[reparent] a node that moves to another parent damages its old place and its new one", async () => {
    const damage = await lastDamage("reparent", [baseline(), change(2, (batch) => batch.insert(RED_BOX, KID))]);
    const both = union([100, 20, 60, 20], [20, 20, 60, 20]);

    expectBetween(damage, both, grow(both, 2));
  }, TIMEOUT_MS);

  test("[live-culled] a live-bound node that moves off the window and back damages its place both times", async () => {
    const lines = await replay("live-culled", [baseline(true), liveRecord(SLOT, 300), liveRecord(SLOT, 0)]);
    const old = union(BLUE, [100, 20, 60, 20]);

    expectBetween(lines[1]?.damage ?? null, old, grow(old, 2));
    expectBetween(lines[2]?.damage ?? null, old, grow(old, 2));
  }, TIMEOUT_MS);

  test("[culled-in] a node that a prop change brings into the window is damaged where it arrives", async () => {
    const add = change(2, (batch) => place(batch.create(LATE, ElementType.view).insert(PAGE, LATE), LATE, 300, 100, 40, 40, 0xffff00ff));
    const move = change(3, (batch) => batch.setF32(LATE, Prop.translateX, -150));
    const lines = await replay("culled-in", [baseline(), add, move]);

    expect(lines[1]?.damage ?? null).toBeNull();
    expectBetween(lines[2]?.damage ?? null, [150, 100, 40, 40], grow([150, 100, 40, 40], 2));
  }, TIMEOUT_MS);

  test("[rollback] a rejected batch leaves nothing damaged, and the batch after it is still measured right", async () => {
    const bad = change(2, (batch) => batch.setColor(RED_BOX, Prop.fill, 0x00ffffff).raw(99, [1]));
    const lines = await replay("rollback", [baseline(), bad, change(3, (batch) => batch.setColor(BLUE_BOX, Prop.fill, 0xffff00ff))]);

    expect(lines[1]?.status).toBe("rejected");
    expect(lines[1]?.damage ?? null).toBeNull();
    expectBetween(lines[2]?.damage ?? null, BLUE, grow(BLUE, 2));
  }, TIMEOUT_MS);

  test("[text-node-swap] a text node replaced inside a text element damages the element's glyphs", async () => {
    const NEW_TEXT = nodeId(30);
    const swap = change(2, (batch) => batch.remove(LABEL, LABEL_TEXT).destroy(LABEL_TEXT).createText(NEW_TEXT, "world").insert(LABEL, NEW_TEXT));
    const damage = await lastDamage("text-node-swap", [baseline(), swap]);

    expect(damage).not.toBeNull();
    expect(contains([16, 156, 90, 40], damage ?? WHOLE), "damage " + JSON.stringify(damage)).toBe(true);
  }, TIMEOUT_MS);

  test("[cap] one op that moves more than 1,024 nodes takes the full compare and gives a right rect", async () => {
    const ROW = nodeId(40);
    const first = new OpBatch().create(PAGE, ElementType.view).insert(1, PAGE).setF32(PAGE, Prop.width, VIEW).setF32(PAGE, Prop.height, VIEW);

    first.create(ROW, ElementType.view).insert(PAGE, ROW).setU32(ROW, Prop.flexDirection, 1);

    for (let at = 0; at < 1100; at += 1) {
      const id = nodeId(100 + at);

      first.create(id, ElementType.view).insert(ROW, id).setF32(id, Prop.width, 1).setF32(id, Prop.height, 4).setColor(id, Prop.fill, (0x01000000 * (1 + (at % 200)) + at * 0x100 + 0xff) >>> 0);
    }

    const damage = await lastDamage("cap", [first.commit(1).record(), change(2, (batch) => batch.setF32(ROW, Prop.paddingLeft, 5))]);

    // The row's 1,100 children are 1 point wide and 4 high at the top, each a different color; all of them shift right by 5, so the whole
    // visible strip changes (same-colored bars would not: a shift by 5 of a repeating pattern leaves its middle as it was).
    expectBetween(damage, [0, 0, VIEW, 4], WHOLE);
  }, TIMEOUT_MS);

  test("[two-changes] two changes far apart in one batch, and a node inserted in front of them, damage every place and stay inside the full compare", async () => {
    const edit = change(2, (batch) => batch.setColor(RED_BOX, Prop.fill, 0x00ffffff).setColor(SHADOW_BOX, Prop.fill, 0xff00ffff));
    const damage = await lastDamage("two-changes", [baseline(), edit], 1, false);

    expect(contains(damage, RED), "damage " + JSON.stringify(damage)).toBe(true);
    expect(contains(damage, [60, 100, 40, 40]), "damage " + JSON.stringify(damage)).toBe(true);

    const front = change(3, (batch) =>
      place(batch.create(LATE, ElementType.view).insert(PAGE, LATE), LATE, 150, 150, 20, 20, 0xffff00ff).setColor(BLUE_BOX, Prop.fill, 0x123456ff).setF32(LABEL, Prop.fontSize, 24),
    );

    const later = await lastDamage("two-changes-insert", [baseline(), edit, front], 1, false);

    expect(contains(later, BLUE) && contains(later, [150, 150, 20, 20]) && contains(later, [20, 160, 60, 24]), "damage " + JSON.stringify(later)).toBe(true);
  }, TIMEOUT_MS);

  test("[mass-change] a change that marks most of the page takes the full compare and gives the same rect", async () => {
    const edit = change(2, (batch) => batch.setF32(PAGE, Prop.opacity, 0.5));

    expectBetween(await lastDamage("mass-change", [baseline(), edit]), [0, 0, 160, 180], WHOLE);
  }, TIMEOUT_MS);

  test("[batch-patch] [batch-grow] a node that shrinks or comes back inside its first size is patched, and one that grows past it is rebuilt", async () => {
    const width = (frame: number, value: number): Buffer => change(frame, (batch) => batch.setF32(RED_BOX, Prop.width, value));
    const lines = await replay("batch-grow", [baseline(), change(2, (batch) => batch.setColor(RED_BOX, Prop.fill, 0x00ffffff)), width(3, 20), width(4, 40), width(5, 80), width(6, 70)]);

    expect(lines.map((line) => line.compare.batch)).toEqual(["rebuilt", "patched", "patched", "patched", "rebuilt", "patched"]);
  }, TIMEOUT_MS);

  test("[batch-grow] a node drawn after the label that grows over the label's glyphs is rebuilt, because patched it would be drawn under them", async () => {
    const add = change(2, (batch) => place(batch.create(LATE, ElementType.view).insert(PAGE, LATE), LATE, 150, 150, 10, 10, 0xffff00ff));
    const size = (frame: number, left: number, width: number): Buffer => change(frame, (batch) => batch.setF32(LATE, Prop.left, left).setF32(LATE, Prop.width, width));
    const lines = await replay("batch-grow-over", [baseline(), add, change(3, (batch) => batch.setColor(LATE, Prop.fill, 0x00ffffff)), size(4, 20, 180)]);

    expect(lines.map((line) => line.compare.batch)).toEqual(["rebuilt", "rebuilt", "patched", "rebuilt"]);
  }, TIMEOUT_MS);

  test("[batch-stale] a change after a frame that had no damage is rebuilt, not patched onto an older batch", async () => {
    const lines = await replay("batch-stale", [baseline(), change(2, (batch) => batch.setColor(RED_BOX, Prop.fill, 0xff0000ff)), change(3, (batch) => batch.setColor(RED_BOX, Prop.fill, 0x00ffffff))]);

    expect(lines.map((line) => line.compare.batch)).toEqual(["rebuilt", "none", "rebuilt"]);
  }, TIMEOUT_MS);

  test("[text] a changed word damages its glyphs inside the label, not the page", async () => {
    const damage = await lastDamage("text", [baseline(), change(2, (batch) => batch.setText(LABEL_TEXT, "hellp"))]);

    expect(damage).not.toBeNull();
    expect(contains([16, 156, 90, 40], damage ?? WHOLE), "damage " + JSON.stringify(damage)).toBe(true);
  }, TIMEOUT_MS);

  test("[scale-2] [scale-1.5] the rect is in device pixels and is rounded outward", async () => {
    const edit = [baseline(), change(2, (batch) => batch.setColor(RED_BOX, Prop.fill, 0x00ffffff))];

    expectBetween(await lastDamage("scale-2", edit, 2), [40, 40, 80, 80], grow([40, 40, 80, 80], 2));
    expectBetween(await lastDamage("scale-1.5", edit, 1.5), [30, 30, 60, 60], grow([30, 30, 60, 60], 2));
  }, TIMEOUT_MS);

  test("[non-finite] a translate that is not a finite number never gives a rect outside the viewport", async () => {
    const lines = await replay("non-finite", [baseline(), change(2, (batch) => batch.setF32(RED_BOX, Prop.translateX, Number.POSITIVE_INFINITY))]);
    const damage = lines.at(-1)?.damage ?? null;

    expect(damage === null || contains(WHOLE, damage), "damage " + JSON.stringify(damage)).toBe(true);
  }, TIMEOUT_MS);
});

type Frame = { readonly type: string; readonly t?: number; readonly drawn?: boolean; readonly damage?: Rect | null; readonly cause?: string };

function frameLines(path: string): Frame[] {
  // SAFETY: the runner writes these fields on its frame lines (engine/scx/README.md).
  return (readTrace(path) as readonly Frame[]).filter((line) => line.type === "frame");
}

type Stats = { readonly frames: number; readonly resized: number; readonly exposed: number };

function stats(stdout: string): Stats {
  const line = stdout.split(/\r?\n/u).find((entry) => entry.includes('"type":"stats"'));

  // SAFETY: the runner's stats line has these counts (engine/scx/README.md).
  const parsed = JSON.parse(line ?? "{}") as { frames?: number; resized?: number; exposed?: number };

  return { frames: parsed.frames ?? -1, resized: parsed.resized ?? -1, exposed: parsed.exposed ?? -1 };
}

function drawnCount(stdout: string): number {
  return stats(stdout).frames;
}

function rectOf(box: { x: number; y: number; width: number; height: number } | undefined): Rect {
  return [box?.x ?? 0, box?.y ?? 0, box?.width ?? 0, box?.height ?? 0];
}

function area(rect: Rect): number {
  return rect[2] * rect[3];
}

/** The tap script of hello-script, with its outputs under artifacts/e2e/damage. */
function tapScript(): string {
  // SAFETY: the fixture is an array of steps, some with a path.
  const steps = JSON.parse(readFileSync(join("tools", "e2e", "fixtures", "hello-script", "tap.json"), "utf8")) as { path?: string }[];

  for (const step of steps) if (step.path !== undefined) step.path = step.path.replace("hello-script", "damage/hello-tap");
  mkdirSync(join(ARTIFACT_DIR, "hello-tap"), { recursive: true });
  const path = join(ARTIFACT_DIR, "hello-tap.script.json");

  writeFileSync(path, JSON.stringify(steps, null, 2));

  return path;
}

describe("damage in the real apps", () => {
  test("[hello-tap] a scripted tap reports the switch and the label, and not the page", async () => {
    const trace = join(ARTIFACT_DIR, "hello-tap.trace.jsonl");
    const run = await runExecutable("scx-hello", ["--script", tapScript(), "--trace", trace]);

    expect(run.code, run.stderr).toBe(0);
    const frames = frameLines(trace);

    expect(frames.length).toBe(2);
    expect(frames[0]?.damage).toEqual([0, 0, 320, 200]);

    const after = readDump(join(ARTIFACT_DIR, "hello-tap", "after.tree.json"));
    const toggle = find(after, "switch")?.rect;
    const title = find(after, "title")?.rect;
    const old = find(readDump(join(ARTIFACT_DIR, "hello-tap", "before.tree.json")), "title")?.rect;

    expect(toggle).toBeDefined();
    expect(title).toBeDefined();
    const switchRect = rectOf(toggle);
    const titleRect = rectOf(title);
    const oldRect = rectOf(old);
    const damage = frames[1]?.damage ?? null;

    // The fill and the knob are the switch; the words, old and new, are inside the label's boxes before and after (the label is centred, so the two differ).
    expect(contains(damage, switchRect), "damage " + JSON.stringify(damage)).toBe(true);
    expect(contains(grow(union(union(switchRect, titleRect), oldRect), 2), damage ?? WHOLE), "damage " + JSON.stringify(damage)).toBe(true);
    expect(area(damage ?? WHOLE)).toBeLessThan(area(WHOLE) / 4);
  }, TIMEOUT_MS);

  test("[idle] a window with nothing to change draws its first frames and then presents nothing", async () => {
    const trace = join(ARTIFACT_DIR, "idle.trace.jsonl");
    const run = await runExecutable("scx-hello", ["--trace", trace, "--exit-after-ms", "1500"]);

    expect(run.code, run.stderr).toBe(0);
    const frames = frameLines(trace);

    expect(frames[0]?.drawn).toBe(true);
    expect(frames[0]?.damage).not.toBeNull();
    expect(frames[0]?.cause).toBe("first");

    // No timing: how long the window takes to settle depends on the machine (ASan on a paravirtual Metal device is slow). A frame
    // after the first needs a reason the OS gave (the Mac exposes a window when it first becomes visible), never a tree change.
    const later = frames.slice(1);
    const counts = stats(run.stdout);

    expect(later.filter((frame) => frame.cause === undefined || /invalidate/u.test(frame.cause)), "frames with no OS event behind them").toEqual([]);
    expect(counts.frames).toBeLessThanOrEqual(1 + counts.resized + counts.exposed);
    expect(counts.frames).toBeLessThanOrEqual(3);
  }, TIMEOUT_MS);

  test("[empty-skip] a batch that draws nothing different asks for a frame, and no frame is drawn", async () => {
    const trace = join(ARTIFACT_DIR, "empty-skip.trace.jsonl");
    const run = await runExecutable("scx-reconcile-lab", ["--scene", "invisible", "--trace", trace, "--exit-after-ms", "1500"]);

    expect(run.code, run.stderr).toBe(0);
    const lines = readTrace(trace);
    const batches = lines.filter((line) => line.type === "batch" && line.ops?.["set_style_block"] === 1);
    const frames = frameLines(trace);
    const skipped = frames.filter((frame) => frame.drawn === false);

    expect(batches.length).toBeGreaterThanOrEqual(8);
    expect(skipped.length).toBeGreaterThanOrEqual(8);
    expect(skipped.every((frame) => frame.damage === null)).toBe(true);
    expect(frames.filter((frame) => frame.drawn === true).length).toBeLessThanOrEqual(3);
    expect(drawnCount(run.stdout)).toBeLessThanOrEqual(3);
  }, TIMEOUT_MS);
});
