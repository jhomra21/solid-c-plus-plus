#pragma once

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "scx/services/service.h"

namespace scx::services {

/** The most calls of an app that may wait for an answer at once. */
inline constexpr std::size_t kMaxWaitingCalls = 1024;

/** The most bytes of JSON in the arguments of one call, and in one answer. */
inline constexpr std::size_t kMaxTextBytes = std::size_t{1024} * 1024;

/** The most bytes of JSON in all answers that JS has not taken yet. */
inline constexpr std::size_t kMaxWaitingBytes = std::size_t{16} * 1024 * 1024;

/**
 * Why a call was refused at once. packages/solid/src/service.ts has the code of each number, in
 * this order.
 */
enum class Refusal : std::uint8_t {
  kNone = 0,
  /** This host has no services at all (a browser). */
  kUnsupported = 1,
  /** A headless run without --services, or the service thread cannot start. */
  kUnavailable = 2,
  kUnknownService = 3,
  kUnknownMethod = 4,
  /** A call before this one ran out of time and still holds the service thread. */
  kBusy = 5,
  kTooManyCalls = 6,
  kArgumentsTooLarge = 7,
  /** The app is shutting down. */
  kClosing = 8,
  /** The engine refused a batch of this app (D-61 Q5), so it takes nothing more from it. */
  kBroken = 9,
};

/** What a script asked for. The arguments are the text of a JSON array. */
struct Request {
  CallKey key;
  std::string_view service;
  std::string_view method;
  std::string_view arguments;
};

/** What JS gets: the answer of a call or, later, an event of a service. */
struct Item {
  enum class Kind : std::uint8_t { kAnswer, kEvent };

  Kind kind = Kind::kAnswer;
  CallKey key;
  bool ok = false;
  /** JSON: the value, or {"code","message"} when it is not ok. */
  std::string text;
};

/** The failure as the text of an Item. */
std::string failure_text(const Failure& failure);

/**
 * What a JS session calls: the Bridge in a window, a Fixture in a headless run. Everything here is
 * for the frame thread.
 */
class Provider {
 public:
  using Clock = std::chrono::steady_clock;

  Provider() = default;
  Provider(const Provider&) = delete;
  Provider& operator=(const Provider&) = delete;
  Provider(Provider&&) = delete;
  Provider& operator=(Provider&&) = delete;
  virtual ~Provider() = default;

  /** An id for a new JS session. */
  SessionId open_session() { return ++last_session_; }
  /** The session is gone: its calls that have not started never run, and no answer comes. */
  virtual void close_session(SessionId session) = 0;

  /** Takes the call, or says why not. It never waits for the service. */
  virtual Refusal call(const Request& request) = 0;
  /** JS no longer waits for this call. Nothing when it has been answered. */
  virtual void cancel(CallKey key) = 0;

  /** Whether take() has something to do or to give. */
  virtual bool ready() const = 0;
  /** The answers since the last take, in order. Each call is in one of them at most. */
  virtual std::vector<Item> take() = 0;
  /** When a call runs out of time, so the loop wakes for it. */
  virtual std::optional<Clock::time_point> next_due() const { return std::nullopt; }

 private:
  SessionId last_session_ = 0;
};

}  // namespace scx::services
