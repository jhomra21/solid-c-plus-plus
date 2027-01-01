#include <chrono>
#include <cstdint>
#include <cstdio>
#include <exception>
#include <filesystem>
#include <format>
#include <iostream>
#include <memory>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "baton.h"
#include "line_log.h"
#include "scx/core/clock.h"
#include "scx/core/json.h"
#include "scx/core/nth.h"
#include "scx/core/planted.h"
#include "scx/js_app.h"
#include "scx/services/bridge.h"
#include "steps.h"

/**
 * The real service bridge with its real thread and a real JS app, one operation at a time: each
 * line of stdin is one, and each gives one line of what happened.
 * tools/tear/models/services.tear.ts writes the lines and holds the results against the promises of
 * D-74. There is no window: a `turn` does what a turn of the window's loop does for JS.
 */
namespace scx::services_model {

namespace {

using services::Bridge;
using services::CancelToken;
using services::Failure;
using services::Lane;
using services::Reply;
using services::Value;
using Args = std::span<const Value>;

LineLog& run_log() {
  static LineLog log;

  return log;
}

/** Never destroyed: a service thread that stays behind still waits in it while the process ends. */
Baton& baton() {
  static auto* const kBaton = new Baton(run_log());

  return *kBaton;
}

/** The time of the bridge. It stands still until an operation moves it. */
Bridge::Clock::time_point& service_time() {
  static Bridge::Clock::time_point time{std::chrono::hours(1)};

  return time;
}

const std::string& text_of(const Value& value, std::string_view what) {
  const auto* text = std::get_if<std::string>(&value.data);

  if (text == nullptr) throw std::runtime_error(std::format("{} is not a text", what));

  return *text;
}

/** work(name, does): says that it began, and ends the way it was asked to. */
Reply work(Args args, const CancelToken& cancel) {
  constexpr std::size_t kArguments = 2;

  if (args.size() != kArguments) throw std::runtime_error("work(name, does)");
  const std::string& name = text_of(args.front(), "the name");
  const std::string& does = text_of(args.back(), "what it does");

  run_log().add(std::format(R"({{"type":"began","name":"{}"}})", name));

  if (does == "throws") throw std::runtime_error("thrown on purpose");

  if (does == "fails") return std::unexpected(Failure{.code = "own", .message = name});

  if (does == "hears" && cancel.cancelled()) {
    return std::unexpected(Failure{.code = "stopped", .message = name});
  }

  return Value{name};
}

services::Registry make_registry() {
  constexpr std::chrono::seconds kBrief{1};
  constexpr std::chrono::seconds kLong{30};
  services::Registry registry;

  for (const auto& [service, lane] : {
           std::pair("alpha", Lane::kWorker),
           std::pair("beta", Lane::kWorker),
           std::pair("framed", Lane::kFrame),
       }) {
    registry.add_service(service, lane);
    registry.add(service, "brief", work, kBrief);
    registry.add(service, "long", work, kLong);
  }

  return registry;
}

class Model {
 public:
  explicit Model(const std::filesystem::path& bundle)
      : bridge_(make_registry(), [] { return service_time(); }),
        document_(std::make_unique<tree::Document>(kOpWords, kStringBytes)) {
    bridge_.set_waker([this] {
      woken_ = true;
      run_log().add(R"({"type":"wake"})");
    });

    auto made = JsApp::create(
        JsAppOptions{.bundle = bundle, .name = "scx-services-model", .services = &bridge_},
        document_.get(), &clock_);

    if (!made) throw std::runtime_error(made.error());
    app_ = std::move(*made);
    std::string error;

    if (!app_->load(error)) throw std::runtime_error(error);
  }

  /** Runs one operation: {"op", and what it needs}. */
  void run(const Value& operation) {
    const Value* op = json::member(operation, "op");
    const std::string_view name = op != nullptr ? text_of(*op, "op") : std::string_view();
    baton().plan(numbers(operation, "inside"));
    (this->*find_operation(name))(operation);
    baton().plan({});
    run_log().add(R"({"type":"end"})");
  }

  std::string stats() const {
    const services::BridgeStats stats = bridge_.stats();

    return std::format(R"({{"thread":{},"calls":{},"late":{}}})", stats.thread, stats.calls,
                       stats.late);
  }

  /** The end of the process, as in run_windowed(): the script goes first. */
  int finish() {
    if (!closed_) {
      baton().plan({Baton::kAll});
      bridge_.shutdown();
    }

    app_.reset();

    return bridge_.finish(0);
  }

 private:
  using Operation = void (Model::*)(const Value&);

  static Operation find_operation(std::string_view wanted) {
    for (const auto& [name, operation] : {
             std::pair<std::string_view, Operation>("js", &Model::js),
             std::pair<std::string_view, Operation>("service", &Model::service),
             std::pair<std::string_view, Operation>("wait", &Model::wait),
             std::pair<std::string_view, Operation>("turn", &Model::turn),
             std::pair<std::string_view, Operation>("reload", &Model::reload),
             std::pair<std::string_view, Operation>("close", &Model::close),
             std::pair<std::string_view, Operation>("drain", &Model::drain),
         }) {
      if (name == wanted) return operation;
    }

    throw std::runtime_error("no such operation");
  }

  static constexpr std::size_t kOpWords = std::size_t{1} << 16U;
  static constexpr std::size_t kStringBytes = std::size_t{1} << 16U;

  static std::vector<int> numbers(const Value& operation, std::string_view name) {
    const Value* list = json::member(operation, name);
    const auto* items = list != nullptr ? std::get_if<json::Array>(&list->data) : nullptr;
    std::vector<int> out;

    if (items == nullptr) return out;
    out.reserve(items->size());

    for (const Value& item : *items) out.push_back(number(item));

    return out;
  }

  static int number(const Value& value) {
    const auto* found = std::get_if<double>(&value.data);

    if (found == nullptr || !(*found >= 0) || *found > Baton::kAll) {
      throw std::runtime_error("expected a number from 0 to 100,000");
    }

    return static_cast<int>(*found);
  }

  static int field(const Value& operation, std::string_view name) {
    const Value* value = json::member(operation, name);

    if (value == nullptr) throw std::runtime_error(std::format("no field {}", name));

    return number(*value);
  }

  /** Calls a function of the app script: {"fn"}. */
  void js(const Value& operation) {
    const Value* name = json::member(operation, "fn");

    if (name == nullptr) throw std::runtime_error("no field fn");
    app_->call(text_of(*name, "fn"));
  }

  /** The service thread takes {"steps"} steps. */
  void service(const Value& operation) { baton_.advance(field(operation, "steps")); }

  /** The time of the deadlines moves by {"ms"}. */
  void wait(const Value& operation) { time_ += std::chrono::milliseconds(field(operation, "ms")); }

  bool turn_due() const {
    const auto due = bridge_.next_due();

    return woken_ || app_->turn_due(clock_.now()) || (due && *due <= service_time());
  }

  /** A turn of the loop, when something would bring it about. */
  void turn(const Value& /*operation*/) {
    if (!turn_due()) return;
    woken_ = false;
    run_log().add(R"({"type":"turn"})");
    app_->dispatch_events();
    app_->frame(clock_.now());
  }

  /** --dev found another bundle in the file. */
  void reload(const Value& /*operation*/) {
    auto fresh = std::make_unique<tree::Document>(kOpWords, kStringBytes);
    const bool reloaded = app_->reload(*fresh) == JsApp::Reload::kReloaded;

    if (reloaded) document_ = std::move(fresh);
    run_log().add(std::format(R"({{"type":"reload","ok":{}}})", reloaded));
  }

  /** The window closes. */
  void close(const Value& /*operation*/) {
    if (std::exchange(closed_, true)) return;
    bridge_.shutdown();
    run_log().add(R"({"type":"closed"})");
  }

  /** Until nothing is left to do, also for calls that only their deadline ends. */
  void drain(const Value& operation) {
    constexpr int kRounds = 4;

    for (int round = 0; round < kRounds; ++round) {
      baton().advance(Baton::kAll);
      turn(operation);
      service_time() += std::chrono::minutes(1);
      turn(operation);
    }

    run_log().add(R"({"type":"drained"})");
  }

  Baton& baton_ = baton();
  Bridge::Clock::time_point& time_ = service_time();
  Bridge bridge_;
  VirtualClock clock_;
  std::unique_ptr<tree::Document> document_;
  std::unique_ptr<JsApp> app_;
  bool woken_ = false;
  bool closed_ = false;
};

void print_result(const Model& model) {
  std::cout << R"({"type":"done","log":)" << run_log().take() << R"(,"stats":)" << model.stats()
            << "}\n"
            << std::flush;
}

int run(const std::filesystem::path& bundle) {
  services::watch_steps(
      [](services::Step step, services::CallKey key) { baton().reach(step, key); });
  Model model(bundle);

  print_result(model);
  std::string line;

  while (std::getline(std::cin, line)) {
    const auto operation = json::parse(line);

    if (!operation) throw std::runtime_error("a line is not JSON: " + operation.error().message);
    model.run(*operation);
    print_result(model);
  }

  return model.finish();
}

/** The baton belongs to this thread, and what the app writes takes its place among the steps. */
int run_logged(const std::filesystem::path& bundle) {
  std::streambuf* const plain = std::cerr.rdbuf(&run_log());

  try {
    const int code = run(bundle);

    std::cerr.rdbuf(plain);

    return code;
  } catch (...) {
    std::cerr.rdbuf(plain);
    throw;
  }
}

}  // namespace

}  // namespace scx::services_model

int main(int argc, char** argv) {
  try {
    const std::span<char*> args(argv, static_cast<std::size_t>(argc));

    if (args.size() != 2) throw std::runtime_error("usage: scx-services-model BUNDLE");

    if (const auto planted = scx::planted::check_environment(); !planted) {
      throw std::runtime_error(planted.error());
    }

    return scx::services_model::run_logged(scx::nth(args, 1));
  } catch (const std::exception& error) {
    std::fputs("scx-services-model: ", stderr);
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
