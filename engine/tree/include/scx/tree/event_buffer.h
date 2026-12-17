#pragma once

#include <cstddef>
#include <cstdint>
#include <expected>
#include <span>
#include <string>
#include <vector>

#include "scx/tree/node_id.h"
#include "scx/tree/schema.h"

namespace scx::tree {

inline constexpr std::uint32_t kEventBufferMagic = 0x31564553;
inline constexpr std::uint32_t kEventBufferVersion = 1;

/** Word positions in the header: magic, version, writeCursor, readCursor, dropped. */
inline constexpr std::size_t kEventHeaderMagic = 0;
inline constexpr std::size_t kEventHeaderVersion = 1;
inline constexpr std::size_t kEventHeaderWriteCursor = 2;
inline constexpr std::size_t kEventHeaderReadCursor = 3;
inline constexpr std::size_t kEventHeaderDropped = 4;
inline constexpr std::size_t kEventHeaderWords = 5;

/** A record is five words: kind, node id, x (f32 bits), y (f32 bits), time in milliseconds. */
inline constexpr std::size_t kEventRecordWords = 5;
inline constexpr std::size_t kDefaultEventRecords = 1024;

/** What happened to which node, where, and when. `kind` is one `kEvent*` bit of the schema. */
struct EventRecord {
  std::uint32_t kind = 0;
  NodeId id = 0;
  float x = 0;
  float y = 0;
  /** Milliseconds on the run's clock, modulo 2^32. */
  std::uint32_t time_ms = 0;
};

/** Everything a drain read: the records in order, and how many were lost to a full buffer. */
struct DrainedEvents {
  std::vector<EventRecord> records;
  std::uint32_t dropped = 0;
};

/**
 * The event buffer (plan section 2): C++ writes pointer, press and later key records, and the
 * reader (the C++ runtime now, the JS host in Phase 2) takes them once per frame. Like the op
 * buffer it is plain u32 words with a header, so a JS host can read the same memory.
 *
 * The engine is the only writer. A full buffer drops the new record and counts it; it never
 * blocks, grows or overwrites an older record. drain() checks the header and the framing of what
 * it reads, because a JS host could have written to the words, and empties the buffer.
 */
class EventBuffer {
 public:
  explicit EventBuffer(std::size_t record_capacity = kDefaultEventRecords);

  /** Appends a record. False, and the dropped count goes up, when the buffer is full. */
  bool push(const EventRecord& record);

  /** Reads and removes every record. The error names what is wrong with the buffer's words. */
  std::expected<DrainedEvents, std::string> drain();

  /** Records waiting. */
  std::size_t size() const;

  /** The waiting records, without taking them. Empty when the buffer is not sound. */
  std::vector<EventRecord> peek() const;

  /** What is wrong with the header and the cursors, or empty when the buffer is sound. */
  std::string check() const;

  /** Forgets every record and the dropped count, and makes the header sound again. */
  void clear() { reset(); }

  /** The count of records lost to a full buffer, which is set back to 0. */
  std::uint32_t take_dropped();

  /** Moves both cursors back to the first record when the reader has taken them all. */
  void rewind_if_empty();

  std::span<const std::uint32_t> words() const { return words_; }
  std::span<std::uint32_t> words() { return words_; }

 private:
  void reset();
  /** What is wrong with the header and cursors, or empty. */
  std::string header_problem(std::size_t read, std::size_t write) const;

  std::vector<std::uint32_t> words_;
};

/** The kind's name from the schema (`press`), or `unknown`. Only single bits have names. */
std::string_view event_kind_name(std::uint32_t kind);

}  // namespace scx::tree
