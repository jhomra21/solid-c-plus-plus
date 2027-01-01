#include "test_services.h"

#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <limits>
#include <mutex>
#include <optional>
#include <set>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <thread>
#include <utility>

#include "scx/core/json.h"
#include "scx/core/nth.h"

namespace scx::services_lab {

namespace {

using services::CancelToken;
using services::Failure;
using services::Lane;
using services::Reply;
using services::Value;
using Args = std::span<const Value>;

/** Names one thread says and another waits for, so that a test puts its steps in order without
 * sleeping. */
class Signals {
 public:
  void say(const std::string& name) {
    const std::scoped_lock lock(mutex_);

    said_.insert(name);
    changed_.notify_all();
  }

  void wait(const std::string& name) {
    std::unique_lock lock(mutex_);

    changed_.wait(lock, [this, &name] { return said_.contains(name); });
  }

 private:
  std::mutex mutex_;
  std::condition_variable changed_;
  std::set<std::string> said_;
};

/** Never destroyed: a call that holds the service thread may still wait on it while the process
 * ends. */
Signals& signals() {
  static auto* const kAll = new Signals;

  return *kAll;
}

std::unexpected<Failure> bad_argument(std::string_view wanted) {
  return std::unexpected(
      Failure{.code = "bad_arguments", .message = "expected " + std::string(wanted)});
}

const std::string* text_at(Args args, std::size_t index) {
  return index < args.size() ? std::get_if<std::string>(&nth(args, index).data) : nullptr;
}

const double* number_at(Args args, std::size_t index) {
  return index < args.size() ? std::get_if<double>(&nth(args, index).data) : nullptr;
}

/** A whole number from 0 to `most`. A double outside the range of an integer must not be cast. */
std::optional<std::int64_t> count_at(Args args, std::size_t index, std::int64_t most) {
  const double* number = number_at(args, index);

  if (number == nullptr || !(*number >= 0) || *number > static_cast<double>(most)) {
    return std::nullopt;
  }

  return static_cast<std::int64_t>(*number);
}

/** A number of milliseconds, at most a day. */
std::optional<std::chrono::milliseconds> time_at(Args args, std::size_t index) {
  constexpr std::chrono::milliseconds kDay = std::chrono::hours(24);
  const auto count = count_at(args, index, kDay.count());

  return count ? std::optional(std::chrono::milliseconds(*count)) : std::nullopt;
}

Reply echo(Args args, const CancelToken& /*cancel*/) {
  return args.empty() ? Value{nullptr} : args.front();
}

/** sleep(ms, name): says `name`, then true after that time. A cancel ends it early. */
Reply sleep(Args args, const CancelToken& cancel) {
  const auto time = time_at(args, 0);

  if (!time) return bad_argument("a number of milliseconds");

  if (const std::string* name = text_at(args, 1); name != nullptr) signals().say(*name);

  if (cancel.wait_for(*time)) {
    return std::unexpected(Failure{.code = "stopped", .message = "the sleep was cancelled"});
  }

  return Value{true};
}

/** hang(): never returns, whatever it is told. */
Reply hang(Args /*args*/, const CancelToken& /*cancel*/) {
  while (true) std::this_thread::sleep_for(std::chrono::hours(1));
}

/** hold(name, started): says `started`, and returns when `name` is said, cancelled or not. */
Reply hold(Args args, const CancelToken& /*cancel*/) {
  const std::string* name = text_at(args, 0);

  if (name == nullptr) return bad_argument("a name");

  if (const std::string* started = text_at(args, 1); started != nullptr) signals().say(*started);
  signals().wait(*name);

  return Value{*name};
}

Reply say(Args args, const CancelToken& /*cancel*/) {
  const std::string* name = text_at(args, 0);

  if (name == nullptr) return bad_argument("a name");
  signals().say(*name);

  return Value{true};
}

/** wait_file(path): true once the file is there, which is how a test outside says "go on". */
Reply wait_file(Args args, const CancelToken& cancel) {
  constexpr std::chrono::milliseconds kLook{5};
  const std::string* path = text_at(args, 0);

  if (path == nullptr) return bad_argument("a path");

  while (!std::filesystem::exists(*path)) {
    if (cancel.wait_for(kLook)) {
      return std::unexpected(Failure{.code = "stopped", .message = "the wait was cancelled"});
    }
  }

  return Value{true};
}

/** append(path, text): adds the text to a file, as an app saves a setting. */
Reply append(Args args, const CancelToken& /*cancel*/) {
  const std::string* path = text_at(args, 0);
  const std::string* text = text_at(args, 1);

  if (path == nullptr || text == nullptr) return bad_argument("a path and a text");
  std::ofstream(*path, std::ios::app) << *text;

  return Value{true};
}

/** Ends slowly, as what a shell extension leaves on a thread may. */
class SlowEnd {
 public:
  explicit SlowEnd(std::chrono::milliseconds time) : time_(time) {}
  SlowEnd(const SlowEnd&) = delete;
  SlowEnd& operator=(const SlowEnd&) = delete;
  SlowEnd(SlowEnd&&) = delete;
  SlowEnd& operator=(SlowEnd&&) = delete;
  ~SlowEnd() { std::this_thread::sleep_for(time_); }

 private:
  std::chrono::milliseconds time_;
};

/** leaves(ms): true at once, and the thread then takes that long to end. */
Reply leaves(Args args, const CancelToken& /*cancel*/) {
  const auto time = time_at(args, 0);

  if (!time) return bad_argument("a number of milliseconds");
  const thread_local SlowEnd kLeft(*time);

  return Value{true};
}

Reply throws(Args /*args*/, const CancelToken& /*cancel*/) {
  throw std::runtime_error("thrown on purpose");
}

/** fails(code, message): a failure of the service's own. */
Reply fails(Args args, const CancelToken& /*cancel*/) {
  const std::string* code = text_at(args, 0);
  const std::string* message = text_at(args, 1);

  if (code == nullptr || message == nullptr) return bad_argument("a code and a message");

  return std::unexpected(Failure{.code = *code, .message = *message});
}

/** bytes(count): a text whose JSON, with its quotes, has that many bytes. */
Reply bytes(Args args, const CancelToken& /*cancel*/) {
  constexpr std::int64_t kMost = std::int64_t{64} * 1024 * 1024;
  const auto count = count_at(args, 0, kMost);

  if (!count || *count < 2) return bad_argument("a count from 2 to 64 MiB");

  return Value{std::string(static_cast<std::size_t>(*count) - 2, 'x')};
}

/** unprintable(kind): an answer that JSON cannot hold. */
Reply unprintable(Args args, const CancelToken& /*cancel*/) {
  const std::string* kind = text_at(args, 0);

  if (kind == nullptr) return bad_argument("a kind");

  if (*kind == "text") return Value{std::string("\xff")};

  if (*kind == "number") return Value{std::numeric_limits<double>::infinity()};

  if (*kind == "message") {
    return std::unexpected(Failure{.code = "own", .message = std::string("\xff")});
  }

  constexpr int kTooDeep = 100;
  Value nested{nullptr};

  for (int depth = 0; depth < kTooDeep; ++depth) {
    json::Array outer;

    outer.push_back(std::move(nested));
    nested = Value{std::move(outer)};
  }

  return nested;
}

/** print(text): a console line, as the app's own are, so a log shows when a method ran. */
Reply print(Args args, const CancelToken& /*cancel*/) {
  const std::string* text = text_at(args, 0);

  if (text == nullptr) return bad_argument("a text");
  std::cerr << R"({"type":"console","level":"log","text":")" << *text << "\"}\n";

  return Value{*text};
}

}  // namespace

void add_services(services::Registry& registry) {
  constexpr std::chrono::seconds kShort{1};
  constexpr std::chrono::seconds kLong{60};

  registry.add_service("test", Lane::kWorker);
  registry.add("test", "echo", echo);
  registry.add("test", "sleep", sleep, kLong);
  registry.add("test", "hang", hang, kLong);
  registry.add("test", "hold", hold, kShort);
  registry.add("test", "say", say);
  registry.add("test", "waitFile", wait_file, kLong);
  registry.add("test", "append", append);
  registry.add("test", "leaves", leaves);
  registry.add("test", "throws", throws);
  registry.add("test", "fails", fails);
  registry.add("test", "bytes", bytes);
  registry.add("test", "unprintable", unprintable);

  registry.add_service("other", Lane::kWorker);
  registry.add("other", "echo", echo);

  registry.add_service("testframe", Lane::kFrame);
  registry.add("testframe", "echo", echo);
  registry.add("testframe", "hold", hold);
  registry.add("testframe", "say", say);
  registry.add("testframe", "print", print);
  registry.add("testframe", "throws", throws);
}

}  // namespace scx::services_lab
