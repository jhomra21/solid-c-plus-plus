#pragma once

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <expected>
#include <functional>
#include <memory>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "scx/core/json.h"

/**
 * Typed C++ services that an app's JS calls and that answer later (D-17, D-74;
 * plans/launcher-l1-design.md, section 4). An app fills a Registry; the Bridge (bridge.h) runs the
 * methods, on the one service thread or on the frame thread, and brings the answers back.
 */
namespace scx::services {

using json::Value;

/** Why a call gave no value. `code` is a stable name for the app, `message` is for people. */
struct Failure {
  std::string code;
  std::string message;
};

using Reply = std::expected<Value, Failure>;

/** One JS session. Never used again, so an answer cannot reach a later script by mistake. */
using SessionId = std::uint64_t;
/** One call of a session. JS chooses it. */
using CallId = std::uint64_t;

/** Names one call among all sessions. */
struct CallKey {
  SessionId session = 0;
  CallId id = 0;

  auto operator<=>(const CallKey&) const = default;
};

/** Where a service's methods run. App code does not see it. */
enum class Lane : std::uint8_t {
  /** On the frame thread, in the turn after the call: never inside it. It must not block. */
  kFrame,
  /** On the service thread: it may block, and it must not touch the tree, JS or the window. */
  kWorker,
};

class CallQueue;

/** What a running method asks to learn that nobody waits for its answer any more. */
class CancelToken {
 public:
  /** A token that is never cancelled, for the frame lane. */
  CancelToken() = default;
  CancelToken(std::shared_ptr<CallQueue> queue, CallKey key);

  /** True once the call was cancelled, ran out of time, or its script or the app went away. */
  bool cancelled() const;
  /** Sleeps until the call is cancelled or `limit` has passed. True when it was cancelled. */
  bool wait_for(std::chrono::milliseconds limit) const;

 private:
  std::shared_ptr<CallQueue> queue_;
  CallKey key_;
};

/**
 * A method checks its own arguments: they are whatever the script sent. What it captures must live
 * as long as the process, or be owned by it: a call that hangs is still inside it when the app is
 * gone.
 */
using Method = std::function<Reply(std::span<const Value> args, const CancelToken& cancel)>;

inline constexpr std::chrono::seconds kDefaultDeadline{10};

struct MethodEntry {
  Lane lane = Lane::kWorker;
  Method run;
  /** How long after the call its promise fails with `timeout`. Not for the frame lane. */
  std::chrono::seconds deadline = kDefaultDeadline;
};

/** The services of an app, by name. Filled before the run, and only read after it. */
class Registry {
 public:
  void add_service(std::string_view service, Lane lane);
  /** Adds a method. add_service(service) must have come first: a mistake here throws. */
  void add(std::string_view service, std::string_view method, Method run,
           std::chrono::seconds deadline = kDefaultDeadline);

  bool has_service(std::string_view service) const;
  /** The method, or null when the service has none of that name. */
  std::shared_ptr<const MethodEntry> find(std::string_view service, std::string_view method) const;

 private:
  struct NamedMethod {
    std::string name;
    std::shared_ptr<const MethodEntry> entry;
  };

  struct Service {
    std::string name;
    Lane lane = Lane::kWorker;
    std::vector<NamedMethod> methods;
  };

  /** An app has a few services with a few methods each, so a look through a list finds them. */
  std::vector<Service> services_;
};

}  // namespace scx::services
