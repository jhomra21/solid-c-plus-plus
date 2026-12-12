// scx-js-run: evaluates scripts on the V8 backend, on a Document with the Host bridge installed,
// and prints what happened as JSON lines. The E2E tests (tools/e2e/js-bridge.test.ts) drive it to
// prove each failure in engine/js/include/scx/js/runtime.h with a real process.
//
//   scx-js-run [global flags] step...
//
// Global flags: --max-heap-mb N, --no-drain (do not drain microtasks after eval and call),
// --tree PATH (write the laid-out tree at the end), --size WxH, --font FILE.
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
//   --shutdown-and-restart destroy the runtime, shut V8 down, try to make a runtime (last step)
// The last line is {"type":"summary",...}. The exit code is 0 unless the command line is wrong.

#include <algorithm>
#include <array>
#include <charconv>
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
#include <vector>

#include "scx/core/nth.h"
#include "scx/js_host/session.h"
#include "scx/js_v8/runtime.h"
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
  bool drain = true;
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
  return flag == "--eval" || flag == "--code" || flag == "--call" || flag == "--on-change";
}

bool is_bare_step(std::string_view flag) {
  static constexpr std::array<std::string_view, 8> kBare{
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

bool apply_global(Options& options, std::string_view flag, std::string_view value) {
  if (flag == "--max-heap-mb") {
    const auto megabytes = parse_number<std::size_t>(value);

    if (!megabytes) return false;
    options.max_heap_mb = *megabytes;
  } else if (flag == "--tree") {
    options.tree = std::filesystem::path(value);
  } else if (flag == "--font") {
    options.font = std::filesystem::path(value);
  } else if (flag == "--size") {
    const std::size_t cross = value.find('x');
    const auto width = parse_number<float>(value.substr(0, cross));

    const auto height =
        parse_number<float>(cross == std::string_view::npos ? "" : value.substr(cross + 1));

    if (!width || !height) return false;
    options.width = *width;
    options.height = *height;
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
        .sync = [this] { sync(); },
        .request_frame = [this] { ++frame_requests_; },
    };

    auto session = scx::js_host::Session::create(
        *runtime_, document_, std::move(hooks), [](std::string_view level, std::string_view text) {
          std::cout << std::format(R"({{"type":"console","level":"{}","text":"{}"}})", level,
                                   escape(text))
                    << '\n';
        });

    if (!session) {
      std::cerr << "scx-js-run: " << session.error().message << '\n';

      return false;
    }

    session_ = std::move(*session);

    return true;
  }

  /** False after shutdown-and-restart: V8 is gone, so no later step can run. */
  bool usable() const { return runtime_ != nullptr; }
  void run(const Step& step);
  void run_environment_step(const Step& step);
  void finish();

 private:
  void sync() {
    session_->bridge().apply();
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
  static void line(std::string_view op, bool ok, std::string_view extra);

  const Options* options_;
  std::unique_ptr<scx::js::Runtime> runtime_;
  scx::text::FontEngine font_;
  scx::tree::Document document_;
  std::unique_ptr<scx::js_host::Session> session_;
  std::uint32_t frame_requests_ = 0;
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
  const auto result = scx::js_v8::shutdown_platform();

  line("shutdown-platform", result.has_value(),
       result ? std::string(R"("live":)") + std::to_string(scx::js_v8::live_runtimes())
              : std::format(R"("error":{})", error_json(result.error())));
}

void Harness::do_shutdown_and_restart() {
  document_.set_change_listener({});
  session_.reset();
  runtime_.reset();
  const auto shut = scx::js_v8::shutdown_platform();
  const auto again = scx::js_v8::create_runtime();

  line("shutdown-and-restart", shut.has_value() && !again.has_value(),
       std::format(R"("shutdown":{},"restartError":{})", shut.has_value(),
                   again ? "null" : error_json(again.error())));
}

void Harness::do_second_runtime() {
  auto second = scx::js_v8::create_runtime();

  if (!second) {
    line("second-runtime", false, std::format(R"("error":{})", error_json(second.error())));

    return;
  }

  const auto result = (*second)->eval("1+1", "second");
  const auto shown = result ? (*second)->display_string(*result) : scx::js::Result<std::string>("");
  const std::size_t live = scx::js_v8::live_runtimes();

  second->reset();
  line("second-runtime", result.has_value(),
       std::format(R"("value":"{}","liveWhileOpen":{},"liveAfter":{})", escape(shown.value_or("")),
                   live, scx::js_v8::live_runtimes()));
}

void Harness::do_dispose_probe() {
  auto doomed = scx::js_v8::create_runtime();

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
  } else {
    do_dispose_probe();
  }
}

void Harness::finish() {
  const std::string tree = tree_json();

  if (options_->tree) {
    std::filesystem::create_directories(options_->tree->parent_path());
    std::ofstream(*options_->tree, std::ios::binary) << tree;
  }

  std::cout
      << std::format(
             R"({{"type":"summary","frameRequests":{},"listenerErrors":{},"listenerError":"{}","nodes":{},"frameSeq":{},"treeHash":"{}"}})",
             frame_requests_, listener_errors_, escape(listener_error_),
             document_.tree().node_count(), document_.tree().frame_seq(), fnv1a(tree))
      << '\n';
}

int run(std::span<const char* const> args) {
  const auto options = parse_options(args);

  if (!options || options->steps.empty()) {
    std::cerr
        << "usage: scx-js-run [--max-heap-mb N] [--no-drain] [--tree PATH] [--font FILE] step...\n";

    return 2;
  }

  auto font = scx::text::FontEngine::load(options->font);

  if (!font) {
    std::cerr << "scx-js-run: " << font.error() << '\n';

    return 1;
  }

  auto runtime = scx::js_v8::create_runtime({.max_heap_mb = options->max_heap_mb});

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
