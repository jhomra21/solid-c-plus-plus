#pragma once

#include <cstdint>
#include <string>
#include <string_view>
#include <utility>

namespace scx::tree {

/** Why a batch, chunk or write was refused. The names are part of the replay tool's output. */
enum class Reason : std::uint8_t {
  kNone,
  kBadMagic,
  kBadVersion,
  kBadCursor,
  kBufferOverflow,
  kZeroWordCount,
  kTruncatedOp,
  kBadWordCount,
  kUnknownOpcode,
  kUnknownProp,
  kUnknownElementType,
  kPropTypeMismatch,
  kBadValue,
  kInvalidId,
  kUnknownId,
  kStaleId,
  kIdInUse,
  kCycle,
  kTextParent,
  kNotAChild,
  kRootOp,
  kNotTextNode,
  kStringRange,
  kBadUtf8,
  kBadSlot,
  kBadCommand,
  kBadEventMask,
  kCommitInChunk,
  kFrameSeqBackwards,
  kNoCommit,
  kPendingChunkLimit,
};

/** A stable snake_case name such as "stale_id". */
std::string_view reason_name(Reason reason);

/** A refusal with the position and opcode that caused it. */
struct Rejection {
  Rejection() = default;
  Rejection(Reason refused, std::string explanation)
      : reason(refused), detail(std::move(explanation)) {}

  Reason reason = Reason::kNone;
  std::string detail;
};

}  // namespace scx::tree
