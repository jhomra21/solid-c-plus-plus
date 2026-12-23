#include "scx/tree/event_buffer.h"

#include <bit>
#include <format>

#include "scx/core/nth.h"
#include "scx/core/planted.h"

namespace scx::tree {

namespace {

bool is_event_kind(std::uint32_t kind) {
  return std::has_single_bit(kind) && (kind & ~kEventMaskAll) == 0;
}

}  // namespace

EventBuffer::EventBuffer(std::size_t record_capacity)
    : words_(kEventHeaderWords + (record_capacity * kEventRecordWords), 0) {
  reset();
}

void EventBuffer::reset() {
  nth(words_, kEventHeaderMagic) = kEventBufferMagic;
  nth(words_, kEventHeaderVersion) = kEventBufferVersion;
  nth(words_, kEventHeaderWriteCursor) = kEventHeaderWords;
  nth(words_, kEventHeaderReadCursor) = kEventHeaderWords;

  nth(words_, kEventHeaderDropped) = 0;
}

std::size_t EventBuffer::size() const {
  const std::size_t write = nth(words_, kEventHeaderWriteCursor);
  const std::size_t read = nth(words_, kEventHeaderReadCursor);

  return write >= read ? (write - read) / kEventRecordWords : 0;
}

std::string EventBuffer::check() const {
  return header_problem(nth(words_, kEventHeaderReadCursor), nth(words_, kEventHeaderWriteCursor));
}

std::vector<EventRecord> EventBuffer::peek() const {
  std::vector<EventRecord> records;

  if (!check().empty()) return records;

  for (std::size_t at = nth(words_, kEventHeaderReadCursor);
       at < nth(words_, kEventHeaderWriteCursor); at += kEventRecordWords) {
    if (!is_event_kind(nth(words_, at))) return {};

    records.push_back({
        .kind = nth(words_, at),
        .id = nth(words_, at + 1),
        .x = std::bit_cast<float>(nth(words_, at + 2)),
        .y = std::bit_cast<float>(nth(words_, at + 3)),
        .time_ms = nth(words_, at + 4),
    });
  }

  return records;
}

std::uint32_t EventBuffer::take_dropped() {
  std::uint32_t& dropped = nth(words_, kEventHeaderDropped);
  const std::uint32_t was = dropped;

  dropped = 0;

  return was;
}

void EventBuffer::rewind_if_empty() {
  if (!check().empty()) return;

  if (nth(words_, kEventHeaderReadCursor) != nth(words_, kEventHeaderWriteCursor)) return;
  nth(words_, kEventHeaderReadCursor) = kEventHeaderWords;
  nth(words_, kEventHeaderWriteCursor) = kEventHeaderWords;
}

bool EventBuffer::push(const EventRecord& record) {
  std::uint32_t& write = nth(words_, kEventHeaderWriteCursor);

  if (write + kEventRecordWords > words_.size()) {
    if (!planted::active(planted::kEventOverflowUncounted)) ++nth(words_, kEventHeaderDropped);

    return false;
  }

  nth(words_, write) = record.kind;
  nth(words_, write + 1) = record.id;
  nth(words_, write + 2) = std::bit_cast<std::uint32_t>(record.x);
  nth(words_, write + 3) = std::bit_cast<std::uint32_t>(record.y);
  nth(words_, write + 4) = record.time_ms;
  write += static_cast<std::uint32_t>(kEventRecordWords);

  return true;
}

std::string EventBuffer::header_problem(std::size_t read, std::size_t write) const {
  if (nth(words_, kEventHeaderMagic) != kEventBufferMagic) {
    return "the event buffer's magic is wrong";
  }

  if (nth(words_, kEventHeaderVersion) != kEventBufferVersion) {
    return "the event buffer's version is not this engine's";
  }

  if (write < kEventHeaderWords || write > words_.size() || read < kEventHeaderWords ||
      read > write) {
    return std::format("the event buffer's cursors are out of range (read {}, write {})", read,
                       write);
  }

  if ((write - kEventHeaderWords) % kEventRecordWords != 0 ||
      (read - kEventHeaderWords) % kEventRecordWords != 0) {
    return "the event buffer holds a torn record";
  }

  return {};
}

std::expected<DrainedEvents, std::string> EventBuffer::drain() {
  const std::size_t write = nth(words_, kEventHeaderWriteCursor);
  const std::size_t read = nth(words_, kEventHeaderReadCursor);
  std::string problem = header_problem(read, write);

  if (!problem.empty()) {
    reset();

    return std::unexpected(std::move(problem));
  }

  DrainedEvents drained{.dropped = nth(words_, kEventHeaderDropped)};

  for (std::size_t at = read; at < write; at += kEventRecordWords) {
    const std::uint32_t kind = nth(words_, at);

    if (!is_event_kind(kind)) {
      reset();

      return std::unexpected(
          std::format("an event record has kind {}, which is not one event", kind));
    }

    drained.records.push_back({
        .kind = kind,
        .id = nth(words_, at + 1),
        .x = std::bit_cast<float>(nth(words_, at + 2)),
        .y = std::bit_cast<float>(nth(words_, at + 3)),
        .time_ms = nth(words_, at + 4),
    });
  }

  reset();

  return drained;
}

std::string_view event_kind_name(std::uint32_t kind) {
  if (!is_event_kind(kind)) return "unknown";

  return nth(kEventNames, static_cast<std::size_t>(std::countr_zero(kind)));
}

}  // namespace scx::tree
