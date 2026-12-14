# Phase 1 M5: incremental damage and batch reuse

Status: accepted by the user, 2026-12-14. Written against `origin/ci/phase1-m5` (0bac3df). Answers to section 6: Q1 A (a forced frame always paints, so step 7 is not done), Q2 A (static and `--bench-touch 64` gated at 2 ms p95 on both machines; `--bench-move 64` and `--bench-cold` reported only), Q3 64, plus one reported run that touches every drawing node. Section 9 holds the draft of D-59.

## 1. Problem and what was measured

`scx-bench-static --bench` forces 2,000 frames of a 5,431-node scene in which nothing changes. Every frame still does all of this:

| Stage | What it does today | Mac (M3 Pro) |
| --- | --- | --- |
| `paint` walk | Visits 5,431 nodes, writes 7,373 instances into `PaintScratch::order` | not split out |
| run batcher (`RunBatcher::batch`) | Grid walk and overlap tests for every instance, then a copy into a new `gpu::Scene` | about 0.94 ms |
| `DamageTracker::compare` | Builds two `DrawRef` orders (about 8,400 items each) and byte-compares every pair in `same_item` | p50 about 0.55 ms |
| record, submit | 7 draw runs | not split out |

`work` p95 is 3.2 to 3.4 ms on the Mac against the 2 ms gate (D-57 P2), and about 1.7 ms on Windows. Replacing `std::equal` with `memcmp` did not help. The user chose to make the engine do less: compare only what changed, and reuse the batch when nothing it depends on changed.

Two more costs were found while reading the code, and this design removes both:

- `paint()` returns `std::move(scratch.order)` when it does not batch, and a fresh local `gpu::Scene batched` when it does. `FrameRenderer::draw` then moves the result into `DamageTracker::keep`. So the scene vectors are allocated and freed every frame, although the comment in `paint.h` says a steady state allocates only the scene it returns.
- `Myers` clears a 34 KB trace (`trace.assign`) every time it is constructed.

## 2. How Rune does it

Read at `HEAD` of `anomalyco/rune`: `crates/rune/src/runtime/paint/keep.rs` and the header of `crates/rune-render/src/damaged.rs`. I did not read `crates/rune/src/window/surface/damage/diff/`.

- Each paint writes one `PaintRec` per node (56 bytes, size asserted): the instance range its subtree emitted (`inst: [u32; 2]`), one past its subtree's last node (`end`), a commit epoch and a hash of the inherited state. The records of this paint and of the last one are two vectors that swap.
- A list of nodes "presented again since the last paint" (`moved`) and one window key (scale, viewport, blending, atlas key, focus) decide what can be reused.
- An unchanged subtree is copied from last frame's instance stream instead of being painted.
- Debug builds paint a subtree they would have copied and report on stderr where the copy would differ.

This design takes the same four ideas at a smaller size: a per-node span record, a list of changed nodes, a frame key, and a checking mode that runs the slow path and compares. It does not copy subtrees instead of painting them. That is the next step if the paint walk itself turns out to be the limit (section 8).

## 3. Failure modes

Written before the design, as D-18 asks. "Check" means the checking mode of section 4.6, which turns each of these into a failed run.

**Missed damage (a changed pixel outside the rect, or a frame skipped that should have drawn).** These are the dangerous ones.

| # | How it fails | What prevents it | Test |
| --- | --- | --- | --- |
| 1 | A prop changes what the node draws and nothing marks the node. | Every `set_bits`, `set_str` and `unset` marks the node. The default is "self"; only `set_listen` marks nothing. | Check, in every suite. `[prop-change]` |
| 2 | A prop changes what descendants draw (opacity, translate, scale, origin, clip, the radii a clip takes) and only the node is marked. | `paint_inherits(prop)` lists them; they mark the subtree. | `[transformed-child]`, `[clip-on]`, `[clip-off]`, new `[opacity-parent]`, `[radius-clip]` |
| 3 | A later prop is added to the schema that descendants inherit, and it is not added to `paint_inherits`. | Nothing static. The check fails the first E2E run that sets the prop above a drawn child. The README of `engine/tree` names the rule. | Check |
| 4 | Layout moves a child that no op touched (a sibling grew). | `Tree::set_rect` marks the subtree whenever the rect differs. Layout writes every moved node's rect. | new `[layout-shift]` |
| 5 | A node is removed and its old place is not damaged. | `Tree::remove` marks the child's slot; the old span of that slot is the old place. | `[removal]` |
| 6 | A destroyed node's slot is reused in the same batch by a node somewhere else. The slot's old span and new span belong to two different nodes. | Marks are by slot and mean "damage the old span and the new span of this slot". Identity never matters. | new `[slot-reuse]` |
| 7 | A reorder (remove, insert) changes draw order and no instance byte. | `insert` marks the child; its old and new span are both damaged. | `[reorder]` |
| 7a | A text node is inserted into or removed from a text element. The text node draws nothing itself, so marking it damages nothing, and the element's glyphs changed. | `insert` and `remove` mark the parent when the child is a text node, as `set_text` does. | `[text]`, new `[text-node-swap]` |
| 8 | A node moves to another parent. Its old and new span are at different places in the draw order, so "pair the old range with the new range" is wrong. | Dirty runs are paired by the count of clean instances before them (section 4.4), not by slot. An unpaired run is damaged whole. | new `[reparent]` |
| 9 | A live slot changes and no op runs. | Paint lists every visited node that has a binding; those nodes are dirty every frame. The list of the last frame is included, so a node that was visible and is now culled damages its old place. | `[live-slot]`, `[live-same]`, new `[live-culled]` |
| 10 | A marked node was culled in one of the two frames, so it has no span there. | Spans are zeroed before each paint. A zero span is an empty range, and the other frame's range is damaged whole. | new `[culled-in]`, `[outside]` |
| 11 | A rejected batch rolls back, and the marks made inside it are wrong (or the list keeps slots that no longer exist). | `Tree::rollback_batch` sets "all". The next frame takes the full compare. | new `[rollback]` |
| 12 | The glyph atlas is emptied while painting, every glyph's `uv` changes, and no node is marked. | `PaintFrame::atlas_reset` is set by the retry branch of `paint()`; the frame then takes the full compare. | `text-cache.test.ts` with the check on |
| 13 | Viewport, scale, clear color, `cull` or batch mode differ from the last frame. | They are compared first; a difference means whole viewport (viewport, clear) or "all" (the rest), as today. | `[scale-2]`, `[first-frame]`, `pointer-window` resize |
| 14 | Expose or a failed render: the window lost its picture. | `forget_damage()` is unchanged and wins over every shortcut. | `[idle]` |
| 15 | A frame is painted and its damage is never read (`track_damage` off), so marks pile up or are lost. | A frame that does not compare clears the marks and forgets the previous frame. The mark list is capped; past the cap it becomes "all". | new `[cap]` |
| 16 | Marks are cleared before the frame that should read them (layout runs after the clear, or two consumers share a document). | One owner: `RetainedPaint` (section 4.5) reads marks after layout and clears them after the compare. `FrameRenderer` and `scx-ops-replay` both use it; nothing else clears. | Check |
| 17 | A shaped line is evicted from the text cache and shaped again with different quads while its node is unmarked. | Believed impossible without an atlas reset (glyph places are stable). Not verified by reading `text_cache.cc` fully. | Check under `text-cache.test.ts` `history` and `cull` fixtures |

**Wrong batch.**

| # | How it fails | What prevents it | Test |
| --- | --- | --- | --- |
| 18 | The batch is reused although an instance changed. | Reuse is decided from the compare's result, which the check verifies, not from a separate flag. | Check; new golden `touched` |
| 19 | A patched instance grew past the bounds its layer was chosen with, so it now overlaps something drawn in the wrong order. | A patch is allowed only when the new bounds lie inside the bounds kept in `RunBatcher::Item`. Otherwise a full rebatch. | new `[batch-grow]` picture equals a fresh process |
| 20 | An instance count or kind changed and the patch writes to a stale slot. | A patch needs the same rect and glyph counts and the same kind at every changed position. | Check compares the patched scene with a full rebatch, as multisets per layer |
| 21 | `batching_pays` flips between frames and a stale batch is drawn. | The batch is dropped whenever paint decides not to batch. | `SCX_BATCH=on|off` runs of the goldens |

**Too much, or too slow.**

| # | How it fails | What prevents it | Test |
| --- | --- | --- | --- |
| 22 | A prop set to its own value damages something. | Marks only choose what is compared; damage is still the byte difference. | `[same-value]` |
| 23 | A change marks the root's subtree (root opacity) and the "incremental" compare costs more than the full one. | Past `kMaxPaintMarks` marks, or when dirty runs cover more than half the instances, the full compare runs. | `[cap]` |
| 24 | The span table costs more than it saves (24 bytes written per visited node). | Measured in step 2 before the compare is switched (section 7). | bench A/B |
| 25 | The check itself hides a bug because it changes behavior. | The check only reads; the frame's result comes from the incremental path in both modes. It may allocate, and it is off in every timed run. | bench asserts `damage.check` is false |

**Cross-OS and tooling.** No tree data changes, so the dump is untouched (P7). Marks, spans and dirty runs are integers; the only sort is on unique integers. Damage rects come from the same float code as today (`-ffp-contract=off`, D-58).

## 4. Design

### 4.1 What the tree records

`engine/tree/include/scx/tree/tree.h`, `engine/tree/src/tree.cc`:

```cpp
enum class PaintMark : std::uint8_t { kNone, kSelf, kSubtree };

/** Marks past this many become "everything": the full compare is cheaper by then. */
constexpr std::uint32_t kMaxPaintMarks = 1024;

class Tree {
 public:
  std::span<const std::uint32_t> paint_marked() const;  // slot indices, each once
  PaintMark paint_mark(std::uint32_t index) const;
  bool paint_all() const;                               // true at start, after a rollback, past the cap
  void clear_paint_marks();
 private:
  void mark_paint(std::uint32_t index, PaintMark mark);
  std::vector<std::uint8_t> paint_marks_;    // one byte per slot, beside slots_, not in Node
  std::vector<std::uint32_t> paint_marked_;  // reserved to kMaxPaintMarks once
  bool paint_all_ = true;
};
```

The marks are a byte per slot outside `Node`, so the batch transaction (`save`, `rollback_batch`) never copies or restores them, and marking does not touch the node.

| Mutation | Mark |
| --- | --- |
| `set_bits`, `set_str`, `unset` | The node: `kSubtree` when `paint_inherits(prop)`, else `kSelf`. Layout props also go through `mark_dirty` as today. |
| `set_text` (a text node) | The parent text element, `kSelf`. |
| `add_binding` | The node: `kSubtree` when `paint_inherits(binding.prop)`, else `kSelf`. |
| `insert(parent, child, before)` | The child, `kSubtree`. (Its old parent is handled by the `remove` that `insert` already calls.) When the child is a text node, which has no span of its own, the parent text element, `kSelf`. |
| `remove(parent, child)` and so `destroy` | The child, `kSubtree`. Killed descendants need no mark: their old spans lie inside the child's. When the child is a text node, the parent text element, `kSelf`. |
| `create`, `create_text`, `set_listen` | None. A node draws only after an `insert`. |
| `set_rect` with a different rect (layout) | The node, `kSubtree`. This is what catches children that layout moved and no op touched. |
| `rollback_batch` | `paint_all_ = true`. |
| Live slot write | None in the tree. See 4.3. |

`paint_inherits(PropId)` is a `switch` in a new `engine/tree/src/paint_props.h`, used by `tree.cc` and `paint.cc`: `kOpacity`, the seven transform props (`kTransformProps` in `tree.cc` today), `kClip`, `kRadius` and the four corner radii (a clip takes its radius from them). Its default is false, which is the safe side for props that only the node reads, and the unsafe side for a new inherited prop (failure 3).

Ancestors are never marked. An ancestor's span grows or shrinks, but damage is about instances, and an ancestor's own instances did not change.

### 4.2 What paint records

`engine/tree/include/scx/tree/paint.h`:

```cpp
/** Where one node's subtree landed in a tree-order scene. All zero: not painted this frame. */
struct NodeSpan {
  std::uint32_t rect_first = 0;   // subtree range in Scene::rects
  std::uint32_t rect_end = 0;
  std::uint32_t glyph_first = 0;  // subtree range in Scene::glyphs
  std::uint32_t glyph_end = 0;
  std::uint32_t run_first = 0;    // index of the first draw run that can hold its instances
  std::uint32_t own = 0;          // its own instances: the first `own` of the subtree in draw order
};
static_assert(sizeof(NodeSpan) == 24);

/** One painted frame in tree order, with what the next frame needs to compare against it. */
struct PaintFrame {
  gpu::Scene order;                      // tree order, never batched
  std::vector<NodeSpan> spans;           // indexed by slot, sized Tree::slot_count()
  std::vector<std::uint32_t> live;       // visited nodes that have a binding
  bool atlas_reset = false;
};
```

Paint is a pre-order walk, so a subtree's instances are one contiguous range in `rects`, one in `glyphs`, and one in draw order. `Painter::paint_node` writes the span at entry and exit (every early return included); a subtree that culling skips writes nothing. `own` is at most two rects (shadow, box) for a view and all glyphs for a text element. A node's position in draw order is `rect_first + glyph_first`.

`PaintScratch` becomes `PaintMemory`: two `PaintFrame`s that swap, the batched `gpu::Scene`, and the `RunBatcher`. Paint writes into the frame it is given and returns nothing by value, so no scene vector is allocated in a steady state. The value-returning `paint()` stays as a thin wrapper for one-shot callers.

Cost: `spans` is zero-filled and rewritten every paint, 130 KB for this scene. Step 2 measures it before anything depends on it.

### 4.3 Live slots

No version counter and no new atomic (D-58 H). Paint appends every visited node with a non-empty `bindings` to `PaintFrame::live`. Each such node, from this frame and from the last, counts as marked: `kSubtree` when one of its bindings is on a `paint_inherits` prop, else `kSelf`. The byte compare then finds whether the value really moved, which keeps `[live-same]` empty.

A bound node that paint did not visit needs no mark: it is inside a subtree that is off the window or outside its clip in this frame, and a live-transformed node is always walked (D-50), so a slot cannot bring it into view unseen.

Cost: proportional to the instances under bound nodes, every painted frame. For 64 meters that is 64 rects.

### 4.4 The incremental compare

`engine/tree/src/damage.cc`. `DamageTracker` no longer owns a scene; it gets both frames:

```cpp
struct DamageResult {
  PixelRect rect;
  bool full = false;                     // the full compare ran
  bool same_shape = false;               // counts equal and every dirty run paired with one of equal length
  std::span<const std::uint32_t> changed;  // draw positions in the compared middles, when same_shape
};

DamageResult DamageTracker::compare(const PaintFrame& previous, const PaintFrame& current,
                                    const Tree& tree);
```

Steps:

1. No previous frame, a different viewport or clear color: whole viewport, as today.
2. `tree.paint_all()`, `current.atlas_reset`, a different scale, cull or batch mode: the **full compare**, which is today's algorithm (`draw_order`, `common_ends`, `keep_order`) run on the two tree-order scenes.
3. Otherwise build dirty runs for each frame. For every marked slot (the tree's marks plus both `live` lists), take its span in that frame: `[first, first + own)` for `kSelf`, the whole subtree for `kSubtree`, as positions in draw order. Sort by start and merge runs that touch or nest.

   ```cpp
   struct DirtyRun {
     std::uint32_t first = 0;         // position in draw order
     std::uint32_t count = 0;
     std::uint32_t clean_before = 0;  // first minus the dirty instances before it
     std::uint32_t run_first = 0;     // where to start walking Scene::runs
   };
   static_assert(sizeof(DirtyRun) == 16);
   ```

4. If the dirty runs cover more than half of either frame, take the full compare.
5. Pair runs across the two frames by `clean_before`. Everything outside the dirty runs is the same sequence in both frames (that is the invariant the marks guarantee), so two runs with the same number of clean instances before them sit in the same gap. A run with no partner is damaged whole.
6. For each pair, fill `before_` and `after_` with only that pair's `DrawRef`s (walking `Scene::runs` from `run_first`), then run the existing `common_ends`, and `keep_order` only when both middles are non-empty and hold more than two items. Add the bounds of what is left. `Myers` stops clearing its trace: it is sized once.
7. `to_pixels` as today.

With no marks and no live nodes, steps 3 to 6 do nothing: the static bench compares zero instances.

The result is a valid damage rect by the same definition as today (outside it, the same instances draw in the same order). It is not always the same rect as the full compare gives: two far-apart changes give two tight pairs here, where the full compare may give up on a long middle and take all of it. It can only be equal or different in tightness, never miss, as long as the invariant holds.

Since the compare now always runs on tree order, the damage of a batched scene no longer depends on how the batcher layered it. The small scenes of `damage.test.ts` are never batched, so their expected rects do not move.

### 4.5 One owner

A new `tree::RetainedPaint` (`engine/tree/include/scx/tree/retained_paint.h`) holds the `PaintMemory` and the `DamageTracker` and does one frame: read the document's marks after layout, paint into the next `PaintFrame`, compare, batch or reuse (section 5), clear the marks, swap. `FrameRenderer::draw` and `Replay::damage_json` in `engine/headless/ops_replay.cc` both call it, so the replay tool tests the code the window runs. `Document` gets `clear_paint_marks()`; the tree stays reachable only as const.

### 4.6 The checking mode

On with `SCX_DAMAGE_CHECK=1` (read once in `FrameRenderer`, like `SCX_BATCH`) and with `scx-ops-replay --damage-check`. Off by default. It reads only, and the frame keeps the incremental result. It fails the frame (`FrameRenderer::draw` returns an error, so the app exits 1; the replay tool exits 1) with a message that names the check, the draw position, and the node whose span holds it:

1. **The invariant.** Walk the instances outside the dirty runs of both frames in step. The counts must match and every pair must be byte-equal. This is the check that catches a missing mark, and it does not depend on the old algorithm.
2. **Emptiness.** Run the full compare on the same two frames. Incremental is empty exactly when full is empty.
3. **Lower bound.** Every instance that is in one frame and not in the other, counted as a multiset of bytes, must lie inside the incremental rect.
4. **Batch.** When a batch was reused or patched, a fresh `RunBatcher::batch` of the same frame must have the same runs and the same instances per layer as a multiset.

`scx-ops-replay --damage-check` also prints `"damageFull"` next to `"damage"`. `damage.test.ts` asserts they are equal in its single-change cases, where they must be, and that incremental is inside full in the multi-change cases.

**Which tests run it.** `tools/e2e/examples.ts` `runExecutable` adds `SCX_DAMAGE_CHECK=1` to every run unless the caller opts out, so all C++ suites run it: `damage`, `hello`, `hello-script`, `reconcile`, `clip-transform`, `paint-lab`, `cards`, `goldens`, `pointer-window`, `text-cache`, `ops-replay`. The timed runs opt out: `bench.test.ts` on a release build and `stress-daw.test.ts`. `bun run test:asan` runs the same files, so the check and the span code also run under ASan and UBSan.

## 5. Batch reuse

**What the batcher's output depends on.** The tree-order scene (each instance's bounds decide its layer, its bytes are copied to the output, the runs follow from the layers), the viewport (the grid and the clamp), and the cell size. Nothing else.

**The key.** No separate generation counter: the compare of section 4.4 already says exactly which draw positions changed, and the check verifies it. Three cases, decided after the compare:

| Case | Condition | What happens | Cost |
| --- | --- | --- | --- |
| Reuse | A batch exists for the last frame, paint still wants to batch, the viewport is the same, and no instance differs. | The kept batched scene is drawn as it is. | 0 |
| Patch | As above, but instances differ; `same_shape` holds; at every changed position the kind is the same and the new bounds lie inside the bounds in `RunBatcher::Item`. | Each changed instance is copied over its slot in the kept batched scene. Layers and runs stay. | proportional to changes |
| Rebatch | Anything else. | `RunBatcher::batch` as today, into the kept output scene (no allocation once warm). | about 0.94 ms on the Mac for this scene |

`RunBatcher::Item` gains `slot` (the instance's index in the output list) and a size assert (`static_assert(sizeof(Item) == 32)`). `items_` is already kept between frames and is in draw order, so a draw position indexes it directly. New entry point: `bool RunBatcher::patch(const gpu::Scene& tree_order, std::span<const std::uint32_t> changed, gpu::Scene& out)`, false when a condition fails, and the caller then rebatches.

Why the patch is correct: a layer assignment stays valid for any bounds that are subsets of the ones it was made with, because the overlap relation can only lose pairs. A fill, opacity or text color change keeps the bounds; a shrinking meter bar fits inside its old bounds; a growing one does not, and rebatches.

**Recommended: no partial rebatch now.** When one instance grows, its layer may rise, and every later instance that overlaps it may follow; the output is a counting sort by layer, so every slot after the first moved layer shifts. Doing that incrementally is a second batcher with its own failure list. The cases that change bounds on many nodes at once (a scroll, a resize) change everything and gain nothing from it. Revisit only if `--bench-move` (section 6) shows a batched scene with a few moving nodes over the gate on a real app.

Memory: three scenes are kept (two tree-order frames and the batched one) where two existed before (the tracker's and the one in flight). That is about 0.7 MB more for this scene, and nothing for a scene that does not batch.

## 6. What the bench measures afterwards

After this change a forced frame of the static scene still walks and paints all 5,431 nodes, then compares nothing and reuses the batch. That is an honest cost for "a frame of a static 5,000-node tree", and it is the D-57 gate as written (`work`, forced redraw, release, windowed). But the gate would no longer see a regression in the compare or the batcher. Three additions keep them measured. None changes the gate's definition or limit.

| Mode | Flag | What each frame does | Exercises |
| --- | --- | --- | --- |
| static | `--bench` (unchanged) | Nothing changes. | paint walk, spans, record, submit |
| touch | `--bench-touch N` | Before the frame, one batch sets `fill` on N drawing nodes (every k-th in pre-order, alternating two colors). | apply, marks, incremental compare, batch patch |
| move | `--bench-move N` | The same with `translate_x` alternating 0 and 1. | apply, marks, compare with moved bounds, full rebatch |
| cold | `--bench-cold` | Every frame is treated as a first frame: marks "all", previous frame forgotten, batch dropped. | full paint and full batch, no compare: a resize or a scale change |

The batch for touch and move is written by the runner through `document_.writer()`, the one mutation path, and is applied inside the timed span in `WindowedApp::on_frame`, so `work` includes apply as P2 says. It bypasses the reconciler; that is safe only because a bench run takes no input and never calls `view` again, and the flags are refused together with `--script`. The C++ builder has no live binding today, which is why these modes use ops and not live slots.

`perf.json` gains, per mode: `damage.mode` (`incremental`, `full` or `whole`, as shares of frames), `damage.marked`, `damage.comparedItems`, `paint.batch` (`reused`, `patched`, `rebuilt` shares), and `damage.check` (must be false).

**Questions for the user.**

- **Q1. Does a forced frame paint?** A (recommended): yes. `--bench` and `--frames` always walk the tree, so the static gate keeps measuring a paint of 5,000 nodes. B: a forced frame whose inputs are all unchanged redraws the kept scene without painting (step 7); the static number then measures record and submit only, and I would not call that the D-57 criterion any more.
- **Q2. Which new modes are gated?** A (recommended): `touch 64` is gated at the same 2 ms p95 on both machines, because it is the common real frame (a hover, a selection, meter colors); `move 64` and `cold` are reported in `perf.json` and the Phase 1 report with no limit until they have been measured once. B: gate all four at 2 ms. `cold` is today's frame minus the compare, about 2.7 ms p95 on the Mac by subtraction, so B fails on the Mac until the batcher or the paint walk gets cheaper. C: report all, gate only static.
- **Q3. N.** 64 (recommended, a mixer's worth) and one run with every drawing node (reported only).

## 7. Rules, determinism, sanitizers, goldens

- **Allocation (D-58 F).** Every per-frame container is kept: the two `PaintFrame`s, the batched scene, `before_`/`after_`, the dirty-run vectors (reserved for `2 * (kMaxPaintMarks + live)`), `paint_marked_`. The scene moves in `paint()` and `DamageTracker::keep` go away, so `allocsPerFrame` for `bench-static` must go down. `bench.test.ts` keeps "last quarter not above first quarter" and adds an upper limit equal to the pre-change p50.
- **Data layout (D-58 D, E).** `NodeSpan` 24 bytes, `DirtyRun` 16, `RunBatcher::Item` 32, each asserted. Marks are a dense byte array. No `std::function`, map or set in the new hot code.
- **Threads (D-58 H).** No new thread, atomic or lock. `LiveSlots` is unchanged.
- **Measurement (D-58 A, I).** Five interleaved rounds of fresh processes per side, per machine, release, with p50, p95, p99 and max of `work`, `paint`, `damage` and `paint.batchMs`; artifacts in `artifacts/bench/m5-incremental-damage/`. No microbenchmarks.
- **Cross-OS (P7).** The tree dump has no new field. Check with the existing `hello-script` tree hash on both machines, and add: the `damage` values of the `damage.test.ts` replay output are byte-equal on Windows and the Mac.
- **Sanitizers.** The spans are indexed by slot, and the previous frame's table can be shorter than the current one; every read checks the size. ASan runs the damage and bench suites with the check on.
- **Goldens.** Pictures must not change. New case in `goldens.test.ts`: `scx-bench-static --script` touches one cell's fill and snaps; the PNG is byte-equal to a fresh process started with that fill (the patch path), and the same for a moved cell (the rebatch path). The existing 5,000-node golden made with batching off still passes with it on.
- **Docs.** `engine/scx/README.md` (damage, batching, `--bench` sections) and `engine/tree/README.md` (the mark table and the `paint_inherits` rule) are updated in the step that changes the behavior.

## 8. Work plan

Each step is one commit that builds, lints and passes the E2E suites on Windows and the Mac before the next. Failure lists come first, as the header comment of the test file each step touches.

| Step | Change | Verified by | Expected gain, and how it is measured |
| --- | --- | --- | --- |
| 0 | Baseline only: run `bench-static` five rounds on both machines at 0bac3df, keep the `perf.json` files. | Artifacts exist. | None. This is side A of every later comparison. |
| 1 | `PaintMemory` with two `PaintFrame`s; `paint()` writes into it; the compare runs on tree-order scenes; `RetainedPaint` owns the frame; `Myers` trace sized once. Still the full compare and a full batch. | All existing suites unchanged. `bench.test.ts`: `allocsPerFrame` p50 drops. `damage.test.ts` passes unmodified. | Small: three vector allocations and frees per frame. A/B `work` p50. |
| 2 | `NodeSpan` recording in `Painter`; `PaintMark`s in `Tree`; `paint_inherits`; `PaintFrame::live`. The result still comes from the full compare. The check runs its part 1 (the invariant) under `SCX_DAMAGE_CHECK=1`, set by `runExecutable`. | Every C++ suite passes with the check on, natively and under `test:asan`. New `damage.test.ts` cases from section 3 pass (they still read the full result). | Negative: the span writes. A/B `paint` p50 must rise by less than 0.05 ms on either machine, or the span is slimmed before going on. |
| 3 | Switch `DamageTracker::compare` to the incremental path. The check gets parts 2 and 3; `scx-ops-replay --damage-check` prints `damageFull`. | `damage.test.ts`: all cases with `damage == damageFull` where expected. `[idle]`, `[empty-skip]`, `[hello-tap]` unchanged. `perf.json` `damage.lastFrame` stays `[0,0,0,0]`. | `damage` p50 from about 0.55 ms (Mac) to under 0.02 ms on the static scene. Read `ms.damage` in `perf.json`. |
| 4 | Batch reuse and patch (`RunBatcher::patch`, `Item::slot`); check part 4. | Goldens `touched` and `moved` byte-equal to fresh processes; `SCX_BATCH=on` and `off` runs of the goldens; `[batch-grow]`. | `paint.batchMs` from about 0.94 ms (Mac) and 0.56 ms (Windows) to 0 on the static scene. |
| 5 | `--bench-touch`, `--bench-move`, `--bench-cold`; the new `perf.json` fields; the gate the user picked in Q2. | `bench.test.ts`: each mode reports its counts (`comparedItems` is 0 for static and at least N for touch; `batch.patched` share is 1 for touch and `rebuilt` share is 1 for move); usage errors for the flags with `--script`. | None: this is the measurement. |
| 6 | Results into `engine/scx/README.md`, D-59 and the Phase 1 report. | `bun run lint`, `typecheck`, `test:lint-rules`. | |
| 7 | Only if Q1 is B: a frame whose marks are empty, with no live node in the last frame and the same viewport, scale, clear, cull and batch mode, skips paint and redraws the kept frame. | New trace field `"painted":false`; expose redraw in `pointer-window.test.ts`. | The paint walk on expose and forced frames. |

**Expected result on the gate.** By subtraction on the Mac: 3.2 to 3.4 ms p95 less about 1.5 ms of compare and batcher at p50 gives roughly 1.7 to 1.9 ms, before the saved allocations and plus the span writes. That is close to the limit and I cannot promise it passes; a p95 does not subtract cleanly. Windows should land near 1.0 ms from 1.7 ms. If the Mac still misses after step 4, the remaining cost is the paint walk and record, and the next lever is Rune's: copy an unmarked subtree's instances from the previous `PaintFrame` (the spans already say where they are) instead of painting it. That needs its own failure list and is not in this plan.

## 9. Draft of D-59

> **D-59. Run batching is adaptive, damage is incremental, and an unchanged batch is reused.** (2026-12-14)
> - **Adaptive batching (5eb5d5b, already built):** paint runs the batcher only when a frame has at least 256 draw runs and an average run of at most 4 instances (`kBatchMinRuns`, `kBatchMaxRunLength` in `batch.h`). `SCX_BATCH=on|off` forces it for measurement. Reason: on the Mac the pass cost stress-daw more than the draw calls it removed (D-58, last result); on Windows it took the 5,000-node scene from 4.64 to 1.56 ms. Rejected: always on; always off; a different grid cell size (8 to 128 px measured, no gain).
> - **Incremental damage (design: `plans/phase-1-m5-incremental-damage.md`):** the tree marks each slot a mutation can change the drawing of (self or subtree; layout marks every node whose rect changed; a rollback marks everything), paint records where each node's subtree landed in the tree-order scene and which visited nodes read live slots, and damage compares only those ranges, old against new. The full compare stays as the fallback (first frame after a rollback, an atlas reset, a scale change, more than 1,024 marks or more than half the instances dirty). Damage is always computed on the tree-order scene. Rejected: a faster byte compare (measured, no gain); hashing instances; a version counter on live slots (a new atomic, D-58 H).
> - **Checking mode:** `SCX_DAMAGE_CHECK=1` and `scx-ops-replay --damage-check` verify, every frame, that everything outside the marked ranges is byte-equal, that incremental and full agree on "nothing changed", that every added or removed instance is inside the rect, and that a reused batch equals a fresh one. A violation fails the run. Every C++ E2E suite runs with it on, including under the sanitizers; timed runs run with it off.
> - **Batch reuse:** the batched scene is kept. It is drawn again when no instance differs, patched in place when the changed instances keep their count and kind and stay inside the bounds their layers were chosen with, and rebuilt otherwise. Rejected for now: a partial rebatch when bounds grow (a second batcher; frames that move many nodes change everything anyway).
> - **The 2 ms gate (D-57 P2) is unchanged:** `work` p95 on forced frames of the static 5,000-node scene, release, windowed, both machines. A forced frame always paints. [Q1] Because the static frame no longer exercises the compare or the batcher, `--bench-touch 64` is gated at the same limit, and `--bench-move 64` and `--bench-cold` are reported. [Q2, Q3]
> - **Results:** [filled in by step 6: before and after, p50/p95/p99/max, both machines, artifact paths]

## 10. Not verified by this design

- The Mac split between the paint walk, record and submit on this scene. Only the compare and batcher numbers were given.
- That a line shaped again after a text-cache eviction gets the same glyph quads when the atlas was not reset (failure 17). The check will show it.
- That `Myers` never reads a trace cell it did not write in the same run, which is what allows dropping the clear. Step 1 must confirm it by reading `start` and `from_above`, or keep a clear of only the rows used.
- Rune's `window/surface/damage/diff` code, which was not read.
