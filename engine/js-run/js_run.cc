// scx-js-run: evaluates scripts on the JS backend this build links (V8 or JavaScriptCore), on a
// Document with the Host bridge installed, and prints what happened as JSON lines. The E2E tests
// (tools/e2e/js-bridge.test.ts) drive it to prove each failure in
// engine/js/include/scx/js/runtime.h with a real process.
//
//   scx-js-run [global flags] step...
//
// Global flags: --max-heap-mb N, --inspectable, --no-drain (do not drain microtasks after eval and
// call),
// --tree PATH (write the laid-out tree at the end), --size WxH and --font FILE,
// --watchdog-ms N (end one entry into JS that runs longer than N ms; default 5000, 0 is off; V8
// only, D-61) and --real-clock (timers and performance.now use the steady clock; the default is a
// virtual clock that moves only on --advance).
//
// Steps, run in order, one JSON line each:
//   --eval FILE            evaluate a script file        --code SOURCE   evaluate source text
//   --call NAME            call a global function; --arg-number N, --arg-string S, --arg-hex HEX
//                          (raw bytes as a string, to hand JS invalid UTF-8) add arguments to it
//   --drain                drain microtasks              --apply         apply the committed ops
//   --swap-buffers         replace the op buffer the sanctioned way (views are detached first)
//   --swap-buffers-raw     replace it behind JS's back (no detach)
//   --on-change NAME       call the global NAME from the document's change listener
//   --shutdown-platform    try to dispose V8             --second-runtime  make, use, destroy one
//   --dispose-probe        use a handle after the runtime that made it was destroyed
//   --shutdown-and-restart destroy the runtime, shut the engine down, try to make a runtime (last
//   step)
//   --info                 print the backend's name and version
//   --gc                   force a full garbage collection
//   --gc-probe             hold many handles across forced collections and read them back
//   --call-bulk N          call the global `bulk` with N distinct 1000-character strings
//   --freed-memory-probe   make an ArrayBuffer over memory, free the memory, destroy the runtime
//   --advance MS           move the virtual clock forward, running the timers that fall due on the
//                          way in due order (each followed by a microtask drain and the frame pump)
//   --frame                one frame: run the timers due now, then the frame hook, drain and apply
//   --sleep MS             wait MS of real time (for --real-clock)
//   --entries              print how many times the host entered JS (timers, calls, hooks, drains)
// A timer callback that throws prints one {"type":"error",...} line, as the examples do on stderr.
// Every script also sees `__scx_probe.eval(code)`, a host function that evaluates code from inside
// a JS call. The last line is {"type":"summary",...}. The exit code is 0 unless the command line is
// wrong.

#include <algorithm>
#include <array>
#include <charconv>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <exception>
#include <filesystem>
#include <format>
#include <fstream>
#include <iostream>
#include <iterator>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

#include "scx/core/clock.h"
#include "scx/core/nth.h"
#include "scx/js/backend.h"
#include "scx/js_host/session.h"
#include "scx/text/font_engine.h"
#include "scx/tree/dump.h"
#include "scx/tree/reason.h"

namespace {

using scx::js::Error;
using scx::js::Value;

struct Step {
  std::string op;
  std::string text;
  std::vector<Value> args;
};

struct Options {
  std::vector<Step> steps;
  std::size_t max_heap_mb = 0;
  bool inspectable = false;
  bool drain = true;
  bool real_clock = false;
  /** The scripts here are test inputs, so the watchdog is on unless a case turns it off. */
  std::size_t watchdog_ms = 5000;
  std::optional<std::filesystem::path> tree;
  std::filesystem::path font = SCX_DEFAULT_FONT_PATH;
  float width = 640;
  float height = 400;
};

std::string escape(std::string_view text) {
  std::string out;

  for (const char letter : text) {
    const auto code = static_cast<unsigned char>(letter);

    if (letter == '"' || letter == '\\') {
      out += '\\';
      out += letter;
    } else if (code < 0x20) {
      out += std::format("\\u{:04x}", code);
    } else {
      out += letter;
    }
  }

  return out;
}

std::string fnv1a(std::string_view text) {
  std::uint64_t hash = 14695981039346656037ULL;

  for (const char letter : text) {
    hash ^= static_cast<unsigned char>(letter);
    hash *= 1099511628211ULL;
  }

  return std::format("{:016x}", hash);
}

std::string error_json(const Error& error) {
  return std::format(R"({{"message":"{}","stack":"{}","kind":"{}"}})", escape(error.message),
                     escape(error.stack),
                     error.kind == scx::js::ErrorKind::kTypeError ? "TypeError" : "Error");
}

std::optional<std::vector<std::uint8_t>> parse_hex(std::string_view hex) {
  if (hex.size() % 2 != 0) return std::nullopt;
  std::vector<std::uint8_t> bytes;

  for (std::size_t at = 0; at < hex.size(); at += 2) {
    std::uint8_t byte = 0;
    const auto done = std::from_chars(hex.data() + at, hex.data() + at + 2, byte, 16);

    if (done.ec != std::errc()) return std::nullopt;
    bytes.push_back(byte);
  }

  return bytes;
}

template <typename Number>
std::optional<Number> parse_number(std::string_view text) {
  Number value{};
  const auto done = std::from_chars(text.data(), text.data() + text.size(), value);

  if (done.ec != std::errc() || done.ptr != text.data() + text.size()) return std::nullopt;

  return value;
}

bool add_argument(Options& options, std::string_view flag, std::string_view value) {
  if (options.steps.empty() || options.steps.back().op != "call") return false;
  std::vector<Value>& args = options.steps.back().args;

  if (flag == "--arg-number") {
    const auto number = parse_number<double>(value);

    if (!number) return false;
    args.push_back(Value::number(*number));
  } else if (flag == "--arg-string") {
    args.push_back(Value::string(std::string(value)));
  } else {
    const auto bytes = parse_hex(value);

    if (!bytes) return false;
    args.push_back(Value::string(std::string(bytes->begin(), bytes->end())));
  }

  return true;
}

bool is_step_with_text(std::string_view flag) {
  return flag == "--eval" || flag == "--code" || flag == "--call" || flag == "--on-change" ||
         flag == "--call-bulk" || flag == "--advance" || flag == "--sleep";
}

bool is_bare_step(std::string_view flag) {
  static constexpr std::array<std::string_view, 14> kBare{
      "--frame",
      "--entries",
      "--info",
      "--gc",
      "--gc-probe",
      "--freed-memory-probe",
      "--drain",
      "--apply",
      "--swap-buffers",
      "--swap-buffers-raw",
      "--shutdown-platform",
      "--second-runtime",
      "--dispose-probe",
      "--shutdown-and-restart",
  };

  return std::ranges::any_of(kBare, [flag](std::string_view name) { return flag == name; });
}

bool apply_size(Options& options, std::string_view value) {
  const std::size_t cross = value.find('x');
  const auto width = parse_number<float>(value.substr(0, cross));

  const auto height =
      parse_number<float>(cross == std::string_view::npos ? "" : value.substr(cross + 1));

  if (!width || !height) return false;
  options.width = *width;
  options.height = *height;

  return true;
}

bool apply_global(Options& options, std::string_view flag, std::string_view value) {
  if (flag == "--max-heap-mb") {
    const auto megabytes = parse_number<std::size_t>(value);

    if (!megabytes) return false;
    options.max_heap_mb = *megabytes;
  } else if (flag == "--watchdog-ms") {
    const auto millis = parse_number<std::size_t>(value);

    if (!millis) return false;
    options.watchdog_ms = *millis;
  } else if (flag == "--tree") {
    options.tree = std::filesystem::path(value);
  } else if (flag == "--font") {
    options.font = std::filesystem::path(value);
  } else if (flag == "--size") {
    return apply_size(options, value);
  } else {
    return false;
  }

  return true;
}

bool consume_valued(Options& options, std::string_view flag, std::string_view value) {
  if (is_step_with_text(flag)) {
    options.steps.push_back({.op = std::string(flag.substr(2)), .text = std::string(value)});

    return true;
  }

  return flag.starts_with("--arg-") ? add_argument(options, flag, value)
                                    : apply_global(options, flag, value);
}

std::optional<Options> parse_options(std::span<const char* const> args) {
  Options options;

  for (std::size_t at = 0; at < args.size(); ++at) {
    const std::string_view flag = scx::nth(args, at);
    const bool has_value = at + 1 < args.size();

    const std::string_view value =
        has_value ? std::string_view(scx::nth(args, at + 1)) : std::string_view();

    if (flag == "--no-drain") {
      options.drain = false;
    } else if (flag == "--real-clock") {
      options.real_clock = true;
    } else if (flag == "--inspectable") {
      options.inspectable = true;
    } else if (is_bare_step(flag)) {
      options.steps.push_back({.op = std::string(flag.substr(2))});
    } else if (has_value && consume_valued(options, flag, value)) {
      ++at;
    } else {
      return std::nullopt;
    }
  }

  return options;
}

std::optional<std::string> read_file(const std::filesystem::path& path) {
  std::ifstream file(path, std::ios::binary);

  if (!file) return std::nullopt;

  return std::string(std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>());
}

/** The document, its fonts and its Host bridge, and the steps that act on them. */
class Harness {
 public:
  Harness(const Options& options, std::unique_ptr<scx::js::Runtime> runtime,
          scx::text::FontEngine font)
      : options_(&options), runtime_(std::move(runtime)), font_(std::move(font)) {}

  bool start() {
    scx::js_host::BridgeHooks hooks{
        .apply = [this] { session_->bridge().apply(); },
        .layout = [this] { lay_out(); },
        .request_frame = [this] { ++frame_requests_; },
    };

    // SAFETY: both clocks derive from scx::Clock; the casts only pick which one the session reads.
    auto session = scx::js_host::Session::create(
        *runtime_, document_, std::move(hooks),
        [](std::string_view level, std::string_view text) {
          std::cout << std::format(R"({{"type":"console","level":"{}","text":"{}"}})", level,
                                   escape(text))
                    << '\n';
        },
        options_->real_clock ? static_cast<const scx::Clock&>(real_clock_)
                             : static_cast<const scx::Clock&>(virtual_clock_));

    if (!session) {
      std::cerr << "scx-js-run: " << session.error().message << '\n';

      return false;
    }

    session_ = std::move(*session);

    return install_probe();
  }

  /** False after shutdown-and-restart: the engine is gone, so no later step can run. */
  bool usable() const { return runtime_ != nullptr; }
  void run(const Step& step);
  void run_environment_step(const Step& step);
  void finish();

 private:
  /** `__scx_probe.eval(code)` evaluates code from inside a JS call: a nested entry into the engine.
   */
  bool install_probe() {
    scx::js::Runtime* runtime = runtime_.get();
    const auto probe = runtime->make_object();

    const auto eval = runtime->make_function(
        "eval", [runtime](std::span<const Value> args) -> scx::js::Result<Value> {
          const std::string* code = args.empty() ? nullptr : args.front().as_string();

          if (code == nullptr) {
            return std::unexpected(
                Error{.message = "eval expects a string", .kind = scx::js::ErrorKind::kTypeError});
          }

          return runtime->eval(*code, "nested");
        });

    const auto set = runtime->set_property(probe, "eval", Value::object(eval));

    if (!set) return false;

    return runtime->set_property(runtime->global(), "__scx_probe", Value::object(probe))
        .has_value();
  }

  void lay_out() {
    ++bridge_layouts_;
    document_.update_layout(font_, options_->width, options_->height);
  }

  std::string tree_json() {
    document_.update_layout(font_, options_->width, options_->height);

    return scx::tree::dump_json(document_.tree());
  }

  void print_result(const Step& step, const scx::js::Result<Value>& result);
  void do_eval(const Step& step);
  void do_call(const Step& step);
  void do_drain();
  void do_apply();
  void do_swap(bool detach);
  void do_on_change(const Step& step);
  static void do_shutdown();
  void do_shutdown_and_restart();
  static void do_second_runtime();
  void do_dispose_probe();
  void run_probe_step(const Step& step);
  void do_info() const;
  void do_advance(const Step& step);
  void do_frame();
  static void do_sleep(const Step& step);
  void do_entries();
  void print_reports();
  scx::Millis now() const {
    return options_->real_clock ? real_clock_.now() : virtual_clock_.now();
  }
  void do_gc();
  void do_gc_probe();
  void do_call_bulk(const Step& step);
  static void do_freed_memory_probe();
  static void line(std::string_view op, bool ok, std::string_view extra);

  const Options* options_;
  std::unique_ptr<scx::js::Runtime> runtime_;
  scx::text::FontEngine font_;
  scx::tree::Document document_;
  std::unique_ptr<scx::js_host::Session> session_;
  scx::VirtualClock virtual_clock_;
  scx::SystemClock real_clock_;
  std::uint32_t frame_requests_ = 0;
  /** How often the bridge asked for a layout. */
  std::uint32_t bridge_layouts_ = 0;
  std::size_t listener_errors_ = 0;
  std::string listener_error_;
};

void Harness::line(std::string_view op, bool ok, std::string_view extra) {
  std::cout << std::format(R"({{"type":"step","op":"{}","ok":{}{}}})", op, ok,
                           extra.empty() ? "" : "," + std::string(extra))
            << '\n';
}

void Harness::print_result(const Step& step, const scx::js::Result<Value>& result) {
  if (!result) {
    line(step.op, false, std::format(R"("error":{})", error_json(result.error())));

    return;
  }

  const auto shown = runtime_->display_string(*result);

  line(step.op, true, std::format(R"("value":"{}")", escape(shown ? *shown : "")));
}

void Harness::do_drain() {
  const auto drained = runtime_->drain_microtasks();

  if (drained) {
    line("drain", true, "");
  } else {
    line("drain", false, std::format(R"("error":{})", error_json(drained.error())));
  }
}

void Harness::do_eval(const Step& step) {
  std::string source = step.text;
  std::string name = "inline";

  if (step.op == "eval") {
    const std::filesystem::path path(step.text);
    const auto text = read_file(path);

    if (!text) {
      line(step.op, false,
           R"("error":{"message":"cannot read the script","stack":"","kind":"Error"})");

      return;
    }

    source = *text;
    name = path.filename().string();
  }

  print_result(step, runtime_->eval(source, name));

  if (options_->drain) do_drain();
}

void Harness::do_call(const Step& step) {
  print_result(step, scx::js::call_global(*runtime_, step.text, step.args));

  if (options_->drain) do_drain();
}

void Harness::do_apply() {
  const scx::tree::ApplyResult result = session_->bridge().apply();
  constexpr std::array<std::string_view, 3> kStatus{"applied", "pending", "rejected"};
  const std::string tree = tree_json();

  line("apply", result.status != scx::tree::ApplyStatus::kRejected,
       std::format(
           R"("status":"{}","reason":"{}","detail":"{}","nodes":{},"frameSeq":{},"treeHash":"{}")",
           kStatus.at(static_cast<std::size_t>(result.status)),
           scx::tree::reason_name(result.reason), escape(result.detail),
           document_.tree().node_count(), document_.tree().frame_seq(), fnv1a(tree)));
}

void Harness::do_swap(bool detach) {
  const std::uint32_t frame_seq = document_.buffer().frame_seq();
  std::vector<std::uint32_t> words(document_.buffer().words().size() * 2, 0);
  std::vector<std::uint8_t> strings(document_.buffer().strings().size() * 2, 0);

  scx::nth(words, 0) = scx::tree::kProtocolMagic;
  scx::nth(words, 1) = scx::tree::kProtocolVersion;
  scx::nth(words, 2) = scx::tree::kHeaderWords;
  scx::nth(words, 4) = frame_seq;

  if (detach) {
    const auto replaced = session_->bridge().replace_buffers(words, strings);

    line("swap-buffers", replaced.has_value(), "");

    return;
  }

  document_.buffer().assign(words, strings);
  line("swap-buffers-raw", true, "");
}

void Harness::do_on_change(const Step& step) {
  document_.set_change_listener([this, name = step.text] {
    const auto result = scx::js::call_global(*runtime_, name, {});

    if (!result) {
      ++listener_errors_;
      listener_error_ = result.error().message;
    }
  });
  line("on-change", true, "");
}

void Harness::do_shutdown() {
  const auto result = scx::js::backend::shutdown_platform();

  line("shutdown-platform", result.has_value(),
       result ? std::string(R"("live":)") + std::to_string(scx::js::backend::live_runtimes())
              : std::format(R"("error":{})", error_json(result.error())));
}

void Harness::do_shutdown_and_restart() {
  document_.set_change_listener({});
  session_.reset();
  runtime_.reset();
  const auto shut = scx::js::backend::shutdown_platform();
  const auto again = scx::js::backend::create_runtime();
  // V8 cannot start again after it is disposed, and that must be an Error and not a crash;
  // JavaScriptCore keeps nothing process-wide, so a runtime can follow.
  const bool as_expected = again.has_value() == scx::js::backend::can_restart();

  line("shutdown-and-restart", shut.has_value() && as_expected,
       std::format(R"("shutdown":{},"restarted":{},"restartError":{})", shut.has_value(),
                   again.has_value(), again ? "null" : error_json(again.error())));
}

void Harness::do_second_runtime() {
  auto second = scx::js::backend::create_runtime();

  if (!second) {
    line("second-runtime", false, std::format(R"("error":{})", error_json(second.error())));

    return;
  }

  const auto result = (*second)->eval("1+1", "second");
  const auto shown = result ? (*second)->display_string(*result) : scx::js::Result<std::string>("");
  const std::size_t live = scx::js::backend::live_runtimes();

  second->reset();
  line("second-runtime", result.has_value(),
       std::format(R"("value":"{}","liveWhileOpen":{},"liveAfter":{})", escape(shown.value_or("")),
                   live, scx::js::backend::live_runtimes()));
}

void Harness::do_dispose_probe() {
  auto doomed = scx::js::backend::create_runtime();

  if (!doomed) {
    line("dispose-probe", false, std::format(R"("error":{})", error_json(doomed.error())));

    return;
  }

  std::vector<std::byte> memory(64);
  auto buffer = (*doomed)->make_array_buffer(memory);

  if (!buffer) {
    line("dispose-probe", false, std::format(R"("error":{})", error_json(buffer.error())));

    return;
  }

  const scx::js::Object& handle = *buffer;
  const bool alive_before = handle->alive();

  doomed->reset();
  const auto length = runtime_->byte_length(handle);

  line("dispose-probe", !length.has_value(),
       std::format(R"("aliveBefore":{},"aliveAfter":{},"error":{})", alive_before, handle->alive(),
                   length ? "null" : error_json(length.error())));
}

void Harness::run(const Step& step) {
  if (step.op == "eval" || step.op == "code") {
    do_eval(step);
  } else if (step.op == "call") {
    do_call(step);
  } else if (step.op == "drain") {
    do_drain();
  } else if (step.op == "apply") {
    do_apply();
  } else {
    run_environment_step(step);
  }
}

void Harness::run_environment_step(const Step& step) {
  if (step.op == "swap-buffers" || step.op == "swap-buffers-raw") {
    do_swap(step.op == "swap-buffers");
  } else if (step.op == "on-change") {
    do_on_change(step);
  } else if (step.op == "shutdown-and-restart") {
    do_shutdown_and_restart();
  } else if (step.op == "shutdown-platform") {
    do_shutdown();
  } else if (step.op == "second-runtime") {
    do_second_runtime();
  } else if (step.op == "dispose-probe") {
    do_dispose_probe();
  } else {
    run_probe_step(step);
  }
}

void Harness::run_probe_step(const Step& step) {
  if (step.op == "info") {
    do_info();
  } else if (step.op == "gc") {
    do_gc();
  } else if (step.op == "gc-probe") {
    do_gc_probe();
  } else if (step.op == "call-bulk") {
    do_call_bulk(step);
  } else if (step.op == "advance") {
    do_advance(step);
  } else if (step.op == "frame") {
    do_frame();
  } else if (step.op == "sleep") {
    do_sleep(step);
  } else if (step.op == "entries") {
    do_entries();
  } else {
    do_freed_memory_probe();
  }
}

void Harness::do_info() const {
  line("info", true,
       std::format(R"("backend":"{}","version":"{}","restartable":{},"inspectable":{})",
                   scx::js::backend::name(), escape(scx::js::backend::version()),
                   scx::js::backend::can_restart(), runtime_->inspectable()));
}

void Harness::print_reports() {
  for (const scx::js_host::Report& report : session_->take_reports()) {
    std::cout << scx::js_host::report_json(report) << '\n';
  }
}

void Harness::do_advance(const Step& step) {
  const auto millis = parse_number<scx::Millis>(step.text);

  if (!millis || *millis < 0 || options_->real_clock) {
    line(
        "advance", false,
        R"("error":{"message":"--advance needs a whole number of ms and the virtual clock","stack":"","kind":"Error"})");

    return;
  }

  const auto ran = session_->advance_virtual(virtual_clock_, virtual_clock_.now() + *millis);

  print_reports();

  if (!ran) {
    line("advance", false, std::format(R"("error":{})", error_json(ran.error())));

    return;
  }

  line("advance", true, std::format(R"("ran":{},"now":{})", *ran, virtual_clock_.now()));
}

void Harness::do_frame() {
  const std::size_t ran = session_->run_timers(now());
  const bool pumped = session_->pump_if_wanted();

  print_reports();
  line("frame", true, std::format(R"("ran":{},"pumped":{},"now":{})", ran, pumped, now()));
}

void Harness::do_sleep(const Step& step) {
  const auto millis = parse_number<std::int64_t>(step.text).value_or(0);

  std::this_thread::sleep_for(std::chrono::milliseconds(millis));
  line("sleep", true, "");
}

void Harness::do_entries() {
  line("entries", true, std::format(R"("jsEntries":{})", session_->js_entries()));
}

void Harness::do_gc() {
  runtime_->collect_garbage();
  line("gc", true, "");
}

/** How many held objects no longer carry the id and name they were given. */
std::size_t count_wrong_objects(scx::js::Runtime& runtime,
                                const std::vector<scx::js::Object>& held) {
  std::size_t wrong = 0;

  for (std::size_t index = 0; index < held.size(); ++index) {
    const auto id = runtime.get_property(scx::nth(held, index), "id");
    const auto name = runtime.get_property(scx::nth(held, index), "name");

    const bool good = id && name && id->as_number() == static_cast<double>(index) &&
                      name->as_string() != nullptr &&
                      *name->as_string() == "object-" + std::to_string(index);

    if (!good) ++wrong;
  }

  return wrong;
}

/** Many handles survive forced collections, and what they point to is still what was written. */
void Harness::do_gc_probe() {
  constexpr std::size_t kCount = 2000;
  std::vector<scx::js::Object> held;
  std::size_t setup_failures = 0;

  for (std::size_t index = 0; index < kCount; ++index) {
    const auto object = runtime_->make_object();
    const std::string name = "object-" + std::to_string(index);

    const bool set = runtime_->set_property(object, "id", Value::number(static_cast<double>(index)))
                         .has_value() &&
                     runtime_->set_property(object, "name", Value::string(name)).has_value();

    if (!set) ++setup_failures;

    held.push_back(object);
  }

  // Garbage on the JS side makes the collector actually move through the heap.
  const auto churn = runtime_->eval(
      "var junk = 0; for (var i = 0; i < 300000; i++) { junk = { a: [i, 'x' + i] }; } junk.a[0]",
      "churn");

  runtime_->collect_garbage();
  runtime_->collect_garbage();
  const std::size_t wrong = count_wrong_objects(*runtime_, held);

  line("gc-probe", wrong == 0 && setup_failures == 0 && churn.has_value(),
       std::format(R"("checked":{},"wrong":{})", held.size(), wrong));
}

/** A call whose arguments are built one at a time, with enough allocation in between to collect. */
void Harness::do_call_bulk(const Step& step) {
  const std::size_t count = parse_number<std::size_t>(step.text).value_or(0);
  std::vector<Value> args;

  for (std::size_t index = 0; index < count; ++index) {
    std::string text = std::format("{:08}", index);

    text.resize(1000, 'x');
    args.push_back(Value::string(std::move(text)));
  }

  const auto defined = runtime_->eval(
      "function bulk() { var total = 0; for (var i = 0; i < arguments.length; i++) { if "
      "(arguments[i].slice(0, 8) !== String(i).padStart(8, '0')) return -1; total += "
      "arguments[i].length; } return total; }",
      "bulk");

  if (!defined) {
    line("call-bulk", false, std::format(R"("error":{})", error_json(defined.error())));

    return;
  }

  const Step call{.op = "call", .text = "bulk", .args = std::move(args)};

  do_call(call);
}

/** An ArrayBuffer over memory the host then frees, and a runtime destroyed after that. */
void Harness::do_freed_memory_probe() {
  const std::size_t before = scx::js::backend::buffer_release_calls();
  auto doomed = scx::js::backend::create_runtime();

  if (!doomed) {
    line("freed-memory-probe", false, std::format(R"("error":{})", error_json(doomed.error())));

    return;
  }

  bool usable = false;

  {
    auto memory = std::make_unique<std::vector<std::byte>>(4096);
    const auto buffer = (*doomed)->make_array_buffer(*memory);

    memory.reset();
    // The memory is gone; the engine is still fine as long as nothing reads the buffer.
    usable = buffer.has_value() && (*doomed)->eval("[1, 2, 3].length", "after-free").has_value();
  }

  doomed->reset();
  const std::size_t after = scx::js::backend::buffer_release_calls();

  line("freed-memory-probe", usable,
       std::format(R"("releaseBefore":{},"releaseAfter":{})", before, after));
}

void Harness::finish() {
  const std::string tree = tree_json();

  if (options_->tree) {
    std::filesystem::create_directories(options_->tree->parent_path());
    std::ofstream(*options_->tree, std::ios::binary) << tree;
  }

  std::cout
      << std::format(
             R"({{"type":"summary","frameRequests":{},"bridgeLayouts":{},"listenerErrors":{},"listenerError":"{}","nodes":{},"frameSeq":{},"treeHash":"{}"}})",
             frame_requests_, bridge_layouts_, listener_errors_, escape(listener_error_),
             document_.tree().node_count(), document_.tree().frame_seq(), fnv1a(tree))
      << '\n';
}

int run(std::span<const char* const> args) {
  const auto options = parse_options(args);

  if (!options || options->steps.empty()) {
    std::cerr << "usage: scx-js-run [--max-heap-mb N] [--watchdog-ms N] [--real-clock] "
                 "[--no-drain] [--tree PATH] [--font FILE] step...\n";

    return 2;
  }

  auto font = scx::text::FontEngine::load(options->font);

  if (!font) {
    std::cerr << "scx-js-run: " << font.error() << '\n';

    return 1;
  }

  auto runtime = scx::js::backend::create_runtime({
      .max_heap_mb = options->max_heap_mb,
      .inspectable = options->inspectable,
      .watchdog_ms = options->watchdog_ms,
  });

  if (!runtime) {
    std::cerr << "scx-js-run: " << runtime.error().message << '\n';

    return 1;
  }

  Harness harness(*options, std::move(*runtime), std::move(*font));

  if (!harness.start()) return 1;

  for (const Step& step : options->steps) {
    if (!harness.usable()) break;

    harness.run(step);
  }

  harness.finish();

  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  try {
    // SAFETY: argv is an array of argc C strings; it is only viewed, never written.
    const std::span<const char* const> args(argv + 1, static_cast<std::size_t>(argc - 1));

    return run(args);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
