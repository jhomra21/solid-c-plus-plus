#pragma once

#include <expected>
#include <string>
#include <string_view>

namespace scx::planted {

/**
 * Faults a test can plant in the engine (tear T1, D-63). A build made with SCX_PLANTED_BUGS (the
 * debug and sanitizer presets, never a release one) reads SCX_PLANT_BUG=<name> once and
 * active(name) is then true for that name only. Any other build has no code for it: active() is a
 * constant false and the optimizer removes the fault.
 */
inline constexpr std::string_view kLayoutNegativeTextHeight = "layout-negative-text-height";
inline constexpr std::string_view kDumpTextWidth = "dump-text-width";

// Tear T2: one per rule of tools/tear/props (edits, pixels, hits, layout).
inline constexpr std::string_view kReconcileSlotReuse = "reconcile-slot-reuse";
inline constexpr std::string_view kStalePaintMark = "stale-paint-mark";
inline constexpr std::string_view kOpacityMovesLayout = "opacity-moves-layout";
inline constexpr std::string_view kAbsoluteTakesFlow = "absolute-takes-flow";
inline constexpr std::string_view kClipIgnoredForText = "clip-ignored-for-text";
inline constexpr std::string_view kHitRightEdgeInclusive = "hit-right-edge-inclusive";
inline constexpr std::string_view kBuilderTextKeyDropped = "builder-text-key-dropped";
inline constexpr std::string_view kTranslateHalfPixel = "translate-half-pixel";
inline constexpr std::string_view kWrapperShiftsChild = "wrapper-shifts-child";
inline constexpr std::string_view kZeroOpacityPaints = "zero-opacity-paints";
inline constexpr std::string_view kLaterSiblingsFade = "later-siblings-fade";

// Tear T3: one per timer rule of tools/tear/models/timers.tear.ts.
inline constexpr std::string_view kTimerTieReversed = "timer-tie-reversed";
inline constexpr std::string_view kTimerEarly = "timer-early";
inline constexpr std::string_view kClearIntervalIgnored = "clear-interval-ignored";
inline constexpr std::string_view kOverdueAtNow = "overdue-at-now";
inline constexpr std::string_view kNowOffByOne = "now-off-by-one";
inline constexpr std::string_view kIdleEntersJs = "idle-enters-js";

// Tear T4: one per part of the rule `reload-leaves-nothing` (tools/tear/models/reload.tear.ts).
inline constexpr std::string_view kReloadKeepsPaintDocument = "reload-keeps-paint-document";
inline constexpr std::string_view kReloadKeepsOldTimers = "reload-keeps-old-timers";
inline constexpr std::string_view kReloadCountsOldTimers = "reload-counts-old-timers";
inline constexpr std::string_view kFailedReloadDropsTree = "failed-reload-drops-tree";
inline constexpr std::string_view kReloadKeepsRouter = "reload-keeps-router";
inline constexpr std::string_view kReloadRunsOldBundle = "reload-runs-old-bundle";

// Tear T5: planted bugs of the deletion proofs (plans/tear-replaced-tests.md). Each is of the kind
// a failure-list row of an old test guards. The per-commit tear steps run the ones that
// tools/tear/plants/plants.ts names.
inline constexpr std::string_view kReconcileTextNotUpdated = "reconcile-text-not-updated";
inline constexpr std::string_view kReconcileKeyedRecreates = "reconcile-keyed-recreates";
inline constexpr std::string_view kReconcileTypeChangeKept = "reconcile-type-change-kept";
inline constexpr std::string_view kOpacityParentUnmarked = "opacity-parent-unmarked";
inline constexpr std::string_view kRadiusClipUnmarked = "radius-clip-unmarked";
inline constexpr std::string_view kLayoutShiftUnmarked = "layout-shift-unmarked";
inline constexpr std::string_view kInsertUnmarked = "insert-unmarked";
inline constexpr std::string_view kTextNodeSwapUnmarked = "text-node-swap-unmarked";
inline constexpr std::string_view kMarkCapDropsMarks = "mark-cap-drops-marks";
inline constexpr std::string_view kBoundsNotInvalidated = "bounds-not-invalidated";
inline constexpr std::string_view kEventOverflowUncounted = "event-overflow-uncounted";
inline constexpr std::string_view kTimerStarvesFrame = "timer-starves-frame";
inline constexpr std::string_view kTimerHugeDelayUnclamped = "timer-huge-delay-unclamped";
inline constexpr std::string_view kStampIgnoresMtime = "stamp-ignores-mtime";
inline constexpr std::string_view kMissingBundleReloads = "missing-bundle-reloads";
inline constexpr std::string_view kRefusedChunkRejectsEarly = "refused-chunk-rejects-early";

// The plants of the tear rule `picture-equals-reference` (tools/tear/props/reference.prop.test.ts):
// faults in how the GPU evaluates the drawing model, which every other picture rule shares on both
// sides.
inline constexpr std::string_view kShaderEdgeFullPixel = "shader-edge-full-pixel";
inline constexpr std::string_view kShaderBorderFringe = "shader-border-fringe";
inline constexpr std::string_view kShaderGradientStraight = "shader-gradient-straight";
inline constexpr std::string_view kShaderClipRadiusZero = "shader-clip-radius-zero";
inline constexpr std::string_view kShaderGlyphHalfTexel = "shader-glyph-half-texel";
inline constexpr std::string_view kShaderShadowWide = "shader-shadow-wide";
inline constexpr std::string_view kPipelineAlphaTwice = "pipeline-alpha-twice";
inline constexpr std::string_view kReadbackKeepsBgra = "readback-keeps-bgra";
inline constexpr std::string_view kShaderOneLevelDim = "shader-one-level-dim";
inline constexpr std::string_view kUploadFirstGlyphTwice = "upload-first-glyph-twice";

// The plants of the tear rule `instances-match-tree` (tools/tear/props/tree.prop.test.ts): wrong
// numbers in what paint emits, which every rule comparing the engine with itself has on both
// sides.
inline constexpr std::string_view kPaintBorderUnscaled = "paint-border-unscaled";
inline constexpr std::string_view kPaintGradientUnmirrored = "paint-gradient-unmirrored";
inline constexpr std::string_view kPaintShadowAxisSwapped = "paint-shadow-axis-swapped";
inline constexpr std::string_view kPaintClipRadiusOfAbove = "paint-clip-radius-of-above";

// Not faults of a picture: their text is not in a shader once, so the run must stop
// (drive.test.ts).
inline constexpr std::string_view kShaderFindMissing = "shader-find-missing";
inline constexpr std::string_view kShaderFindTwice = "shader-find-twice";

// The service bridge (tools/e2e/services.test.ts): the first and last answer of a turn change
// places, and a service thread that cannot start, which no test can bring about from outside.
inline constexpr std::string_view kServiceSwapsIds = "service-swaps-ids";
inline constexpr std::string_view kServiceNoThread = "service-no-thread";

// One per rule of the model service-settles-once (tools/tear/models/services.tear.ts).
inline constexpr std::string_view kServiceAnswersTwice = "service-answers-twice";
inline constexpr std::string_view kServiceAnswerCrossesReload = "service-answer-crosses-reload";
inline constexpr std::string_view kServiceTimeoutMarksNext = "service-timeout-marks-next";
inline constexpr std::string_view kServiceDropsAtClose = "service-drops-at-close";
inline constexpr std::string_view kServiceLostWake = "service-lost-wake";
inline constexpr std::string_view kServiceCancelledRuns = "service-cancelled-runs";
inline constexpr std::string_view kServiceCountsTimeouts = "service-counts-timeouts";
inline constexpr std::string_view kServiceIdReused = "service-id-reused";

// A lock left out of the bridge, for the thread sanitizer (tools/e2e/race.test.ts).
inline constexpr std::string_view kServiceEmptyUnlocked = "service-empty-unlocked";

// Phase 3 M1: the plants of the text rules (tools/tear/props/text-layout.prop.test.ts). The last
// one is a difference between the hosts; it is in the native one, because no WebAssembly build has
// plants.
inline constexpr std::string_view kWrapOffByOneCluster = "wrap-off-by-one-cluster";
inline constexpr std::string_view kLineDropsTrailingCluster = "line-drops-trailing-cluster";
inline constexpr std::string_view kLinebreakIgnoresMandatory = "linebreak-ignores-mandatory";
inline constexpr std::string_view kBidiSkipsL2 = "bidi-skips-l2";
inline constexpr std::string_view kBidiOrdersParagraph = "bidi-orders-paragraph";
inline constexpr std::string_view kRebreakKeepsOldAlign = "rebreak-keeps-old-align";
inline constexpr std::string_view kRefKeepsOldStyle = "ref-keeps-old-style";
inline constexpr std::string_view kLineCacheIgnoresWidth = "line-cache-ignores-width";
inline constexpr std::string_view kMeasureReadsLastWidth = "measure-reads-last-width";
inline constexpr std::string_view kCaretMidCluster = "caret-mid-cluster";
inline constexpr std::string_view kWasmAdvanceRoundsDown = "wasm-advance-rounds-down";

// Phase 3 M7: one or two per rule of the edit model (tools/tear/models/edit.tear.ts).
inline constexpr std::string_view kDeleteForwardOffByOne = "delete-forward-off-by-one";
inline constexpr std::string_view kPasteKeepsNewlineSingleLine = "paste-keeps-newline-single-line";
inline constexpr std::string_view kUndoMergesAcrossPaste = "undo-merges-across-paste";
inline constexpr std::string_view kMaxLengthCountsBytes = "max-length-counts-bytes";
inline constexpr std::string_view kImePreeditLeaks = "ime-preedit-leaks";
inline constexpr std::string_view kEchoResetsCaret = "echo-resets-caret";
inline constexpr std::string_view kValueStaleApplied = "value-stale-applied";
inline constexpr std::string_view kAppWriteRaisesSeq = "app-write-raises-seq";

// Scx-launch's two services (tools/e2e/launch-plants.ts). The disk that fills up or fails is not a
// fault of ours: no test can bring it about from outside.
inline constexpr std::string_view kLaunchOpensAnyId = "launch-opens-any-id";
inline constexpr std::string_view kLaunchKeepsCancelledList = "launch-keeps-cancelled-list";
inline constexpr std::string_view kLaunchListIgnoresCancel = "launch-list-ignores-cancel";
inline constexpr std::string_view kLaunchWriteInPlace = "launch-write-in-place";
inline constexpr std::string_view kLaunchDiskFull = "launch-disk-full";
inline constexpr std::string_view kLaunchCleanUpFails = "launch-clean-up-fails";

#ifdef SCX_PLANTED_BUGS
bool active(std::string_view name);
#else
constexpr bool active(std::string_view /*name*/) { return false; }
#endif

/**
 * Checks SCX_PLANT_BUG at the start of a run: empty or unset is fine; a name no plant has, or any
 * name in a build that has no planted bugs, is an error (a plant run must never pass because the
 * fault was not there).
 */
std::expected<void, std::string> check_environment();

}  // namespace scx::planted
