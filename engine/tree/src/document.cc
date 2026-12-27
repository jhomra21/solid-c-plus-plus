#include "scx/tree/document.h"

#include <algorithm>

#include "scx/core/nth.h"

namespace scx::tree {

Document::Document(std::size_t op_words, std::size_t string_bytes)
    : buffer_(op_words, string_bytes), writer_(&buffer_, this) {}

Rejection Document::check_header() const {
  const std::span<const std::uint32_t> words = buffer_.words();

  if (nth(words, kHeaderMagic) != kProtocolMagic)
    return {Reason::kBadMagic, "the header magic is wrong"};

  if (nth(words, kHeaderVersion) != kProtocolVersion) {
    return {Reason::kBadVersion, "the protocol version is not this engine's"};
  }

  if (buffer_.write_cursor() < kHeaderWords) {
    return {Reason::kBadCursor, "writeCursor is inside the header"};
  }

  if (buffer_.write_cursor() > words.size() || buffer_.string_cursor() > buffer_.strings().size()) {
    return {Reason::kBufferOverflow, "a cursor is past the end of its buffer"};
  }

  return {};
}

bool Document::flush_chunk(OpBuffer& buffer) {
  Rejection refusal = &buffer == &buffer_ ? check_header() : Rejection{};

  if (refusal.reason == Reason::kNone) {
    const auto ops = buffer.words().subspan(kHeaderWords, buffer.write_cursor() - kHeaderWords);
    const auto strings = buffer.strings().first(buffer.string_cursor());
    Chunk chunk{.ops = {ops.begin(), ops.end()}, .strings = {strings.begin(), strings.end()}};

    refusal = check_chunk(chunk);
    const std::size_t words = chunk.ops.size() + ((chunk.strings.size() + 3) / 4);

    if (refusal.reason == Reason::kNone && words > kMaxPendingChunkWords - pending_chunk_words_) {
      refusal = {Reason::kPendingChunkLimit, "the pending chunks would hold more than the limit"};
    }

    if (refusal.reason == Reason::kNone) {
      pending_chunk_words_ += words;
      chunks_.push_back(std::move(chunk));
    }
  }

  buffer.reset();

  if (refusal.reason == Reason::kNone) return true;

  if (chunk_error_.reason == Reason::kNone) chunk_error_ = std::move(refusal);

  return false;
}

void Document::discard_chunks() {
  chunks_.clear();
  pending_chunk_words_ = 0;
  chunk_error_ = {};
}

ApplyResult Document::drop(ApplyResult result) {
  result.status = ApplyStatus::kRejected;
  result.frame_seq = tree_.frame_seq();
  discard_chunks();
  buffer_.reset();

  return result;
}

ApplyResult Document::apply() {
  const auto started = std::chrono::steady_clock::now();
  ApplyResult result = apply_batch();

  apply_time_ += std::chrono::duration_cast<std::chrono::nanoseconds>(
      std::chrono::steady_clock::now() - started);

  return result;
}

ApplyResult Document::apply_batch() {
  if (chunk_error_.reason != Reason::kNone) {
    return drop({
        .reason = chunk_error_.reason,
        .detail = "a flushed chunk was refused: " + chunk_error_.detail,
    });
  }

  if (const Rejection bad = check_header(); bad.reason != Reason::kNone) {
    return drop({.reason = bad.reason, .detail = bad.detail});
  }

  const std::uint32_t used = buffer_.write_cursor() - kHeaderWords;
  const auto ops = buffer_.words().subspan(kHeaderWords, used);
  const auto strings = buffer_.strings().first(buffer_.string_cursor());
  ApplyResult result = decode_batch(tree_, chunks_, ops, strings);

  if (result.status == ApplyStatus::kRejected) return drop(std::move(result));

  if (result.status == ApplyStatus::kPending) return result;
  chunks_.clear();
  pending_chunk_words_ = 0;

  if (change_listener_ && result.stats.ops > result.stats.commits) change_listener_();
  const std::size_t tail = used - result.consumed_words;

  if (tail == 0) {
    buffer_.reset();

    return result;
  }

  // The ops after the last COMMIT belong to the next batch. Their strings stay where they are.
  const auto words = buffer_.words();

  std::ranges::copy(words.subspan(kHeaderWords + result.consumed_words, tail),
                    words.begin() + kHeaderWords);
  buffer_.set_write_cursor(static_cast<std::uint32_t>(kHeaderWords + tail));

  return result;
}

ApplyResult Document::commit() {
  writer_.commit();

  if (!writer_.ok()) {
    const WriteError error = writer_.error();

    writer_.clear_error();

    return drop({
        .reason =
            error == WriteError::kChunkRejected ? chunk_error_.reason : Reason::kBufferOverflow,
        .detail = "the writer could not fit the batch, so it was dropped",
    });
  }

  return apply();
}

void Document::update_layout(text::FontEngine& font, float width, float height) {
  layout_.compute(tree_, font, width, height);
}

}  // namespace scx::tree
