#include "scx/tree/reason.h"

#include <array>

#include "scx/core/nth.h"

namespace scx::tree {

namespace {

constexpr std::array<std::string_view, 31> kNames = {
    "none",
    "bad_magic",
    "bad_version",
    "bad_cursor",
    "buffer_overflow",
    "zero_word_count",
    "truncated_op",
    "bad_word_count",
    "unknown_opcode",
    "unknown_prop",
    "unknown_element_type",
    "prop_type_mismatch",
    "bad_value",
    "invalid_id",
    "unknown_id",
    "stale_id",
    "id_in_use",
    "cycle",
    "text_parent",
    "not_a_child",
    "root_op",
    "not_text_node",
    "string_range",
    "bad_utf8",
    "bad_slot",
    "bad_command",
    "bad_event_mask",
    "commit_in_chunk",
    "frame_seq_backwards",
    "no_commit",
    "pending_chunk_limit",
};

}  // namespace

std::string_view reason_name(Reason reason) {
  const auto index = static_cast<std::size_t>(reason);

  return index < kNames.size() ? nth(kNames, index) : "unknown";
}

}  // namespace scx::tree
