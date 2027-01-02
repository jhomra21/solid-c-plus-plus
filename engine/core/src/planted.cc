#include "scx/core/planted.h"

#include <algorithm>
#include <array>
#include <cstdlib>
#include <format>

namespace scx::planted {

namespace {

/** The plant the environment names; read once, on the main thread, before any other thread exists.
 */
const std::string& chosen() {
  static const std::string kName = [] {
    const char* text = std::getenv("SCX_PLANT_BUG");

    return text != nullptr ? std::string(text) : std::string();
  }();

  return kName;
}

}  // namespace

#ifdef SCX_PLANTED_BUGS
bool active(std::string_view name) { return chosen() == name; }
#endif

std::expected<void, std::string> check_environment() {
  const std::string& name = chosen();

  if (name.empty()) return {};

#ifdef SCX_PLANTED_BUGS
  constexpr auto kNames = std::to_array<std::string_view>({
      kLayoutNegativeTextHeight,
      kDumpTextWidth,
      kReconcileSlotReuse,
      kStalePaintMark,
      kOpacityMovesLayout,
      kAbsoluteTakesFlow,
      kClipIgnoredForText,
      kHitRightEdgeInclusive,
      kBuilderTextKeyDropped,
      kTranslateHalfPixel,
      kWrapperShiftsChild,
      kZeroOpacityPaints,
      kLaterSiblingsFade,
      kTimerTieReversed,
      kTimerEarly,
      kClearIntervalIgnored,
      kOverdueAtNow,
      kNowOffByOne,
      kIdleEntersJs,
      kReloadKeepsPaintDocument,
      kReloadKeepsOldTimers,
      kReloadCountsOldTimers,
      kFailedReloadDropsTree,
      kReloadKeepsRouter,
      kReloadRunsOldBundle,
      kReconcileTextNotUpdated,
      kReconcileKeyedRecreates,
      kReconcileTypeChangeKept,
      kOpacityParentUnmarked,
      kRadiusClipUnmarked,
      kLayoutShiftUnmarked,
      kInsertUnmarked,
      kTextNodeSwapUnmarked,
      kMarkCapDropsMarks,
      kBoundsNotInvalidated,
      kEventOverflowUncounted,
      kTimerStarvesFrame,
      kTimerHugeDelayUnclamped,
      kStampIgnoresMtime,
      kMissingBundleReloads,
      kRefusedChunkRejectsEarly,
      kShaderEdgeFullPixel,
      kShaderBorderFringe,
      kShaderGradientStraight,
      kShaderClipRadiusZero,
      kShaderGlyphHalfTexel,
      kShaderShadowWide,
      kPipelineAlphaTwice,
      kReadbackKeepsBgra,
      kShaderOneLevelDim,
      kUploadFirstGlyphTwice,
      kPaintBorderUnscaled,
      kPaintGradientUnmirrored,
      kPaintShadowAxisSwapped,
      kPaintClipRadiusOfAbove,
      kShaderFindMissing,
      kShaderFindTwice,
      kServiceSwapsIds,
      kServiceNoThread,
      kServiceAnswersTwice,
      kServiceAnswerCrossesReload,
      kServiceTimeoutMarksNext,
      kServiceDropsAtClose,
      kServiceLostWake,
      kServiceCancelledRuns,
      kServiceCountsTimeouts,
      kServiceIdReused,
      kServiceEmptyUnlocked,
      kWrapOffByOneCluster,
      kLineDropsTrailingCluster,
      kLinebreakIgnoresMandatory,
      kBidiSkipsL2,
      kBidiOrdersParagraph,
      kRebreakKeepsOldAlign,
      kRefKeepsOldStyle,
      kLineCacheIgnoresWidth,
      kMeasureReadsLastWidth,
      kCaretMidCluster,
      kWasmAdvanceRoundsDown,
      kDeleteForwardOffByOne,
      kPasteKeepsNewlineSingleLine,
      kUndoMergesAcrossPaste,
      kMaxLengthCountsBytes,
      kImePreeditLeaks,
      kEchoResetsCaret,
      kValueStaleApplied,
      kAppWriteRaisesSeq,
      kLaunchOpensAnyId,
      kLaunchKeepsCancelledList,
      kLaunchListIgnoresCancel,
      kLaunchWriteInPlace,
      kLaunchDiskFull,
      kLaunchCleanUpFails,
  });

  if (std::ranges::find(kNames, name) != kNames.end()) return {};
  std::string known;

  for (const std::string_view each : kNames)
    known += (known.empty() ? "" : ", ") + std::string(each);

  return std::unexpected(
      std::format("SCX_PLANT_BUG={} names no plant; the plants are {}", name, known));
#else
  return std::unexpected(std::format(
      "SCX_PLANT_BUG={} is set, but this build has no planted bugs (SCX_PLANTED_BUGS is off)",
      name));
#endif
}

}  // namespace scx::planted
