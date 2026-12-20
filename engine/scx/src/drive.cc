#include "drive.h"

#include <cstdint>
#include <format>
#include <istream>
#include <optional>
#include <ostream>
#include <string>
#include <string_view>

#include "json.h"
#include "scx/tree/dump.h"
#include "scx/tree/op_buffer.h"
#include "scx/tree/tree.h"

namespace scx::detail {

namespace {

/** The longest line kept; a longer one is read to its end and refused. */
constexpr std::size_t kMaxLineBytes = std::size_t{16} * 1024 * 1024;

constexpr std::uint64_t kFnvOffset = 14695981039346656037ULL;
constexpr std::uint64_t kFnvPrime = 1099511628211ULL;

struct Line {
  std::string text;
  bool too_long = false;
};

/** The next line without its newline, or nothing at the end of the input. A last line with no
 * newline counts. */
std::optional<Line> read_line(std::istream& in) {
  Line line;
  bool any = false;

  for (int letter = in.get(); letter != std::char_traits<char>::eof(); letter = in.get()) {
    any = true;

    if (letter == '\n') return line;

    if (line.text.size() < kMaxLineBytes) {
      line.text.push_back(static_cast<char>(letter));
    } else {
      line.too_long = true;
    }
  }

  if (!any) return std::nullopt;

  return line;
}

bool blank(std::string_view text) {
  return text.find_first_not_of(" \t\r") == std::string_view::npos;
}

std::uint64_t fnv1a(std::string_view bytes) {
  std::uint64_t hash = kFnvOffset;

  for (const char letter : bytes) {
    hash ^= static_cast<unsigned char>(letter);
    hash *= kFnvPrime;
  }

  return hash;
}

class Drive {
 public:
  explicit Drive(const DriveEnv& env) : env_(env), out_(env.script.out) {}

  std::size_t run() {
    while (auto line = read_line(*env_.in)) {
      ++line_;

      if (!line->text.empty() && line->text.back() == '\r') line->text.pop_back();

      if (blank(line->text)) continue;
      ++step_;

      if (line->too_long) {
        fail(std::format("line {} is longer than {} bytes", line_, kMaxLineBytes));
      } else {
        step(line->text);
      }

      out_->flush();
    }

    return failed_;
  }

 private:
  void fail(const std::string& message) {
    ++failed_;
    *out_ << std::format(R"({{"type":"error","n":{},"line":{},"message":{}}})", step_, line_,
                         tree::json_string(message))
          << '\n';
  }

  void step(const std::string& text) {
    const auto parsed = json::parse(text);

    if (!parsed) {
      const json::ParseError& error = parsed.error();

      fail(std::format("--drive line {}: {} (column {})", line_, error.message, error.column));

      return;
    }

    const json::Value* name = json::member(*parsed, "step");
    const std::string* known = name != nullptr ? std::get_if<std::string>(&name->data) : nullptr;

    if (known != nullptr && *known == "state") {
      state(*parsed);
    } else if (known != nullptr && *known == "call") {
      call(*parsed);
    } else {
      script_step(text);
    }
  }

  /** The two extra steps take exactly the fields they name. */
  bool only_fields(const json::Value& value, std::string_view step_name,
                   std::initializer_list<std::string_view> allowed) {
    const auto* object = std::get_if<json::Object>(&value.data);

    if (object == nullptr) return true;

    for (const json::Member& member : *object) {
      bool known = false;

      for (const std::string_view field : allowed) known = known || member.key == field;

      if (!known) {
        fail(std::format(R"(--drive line {}: step "{}" has no field "{}")", line_, step_name,
                         member.key));

        return false;
      }
    }

    return true;
  }

  void script_step(const std::string& text) {
    auto parsed = script::parse_script("[" + text + "]", std::format("--drive line {}", line_));

    if (!parsed) {
      fail(parsed.error());

      return;
    }

    if (parsed->steps.empty()) {
      fail(std::format("--drive line {}: no step", line_));

      return;
    }

    parsed->steps.front().number = step_;

    if (const Outcome ran = run_script(*parsed, env_.script); !ran) fail(ran.error());
  }

  void call(const json::Value& value) {
    if (!only_fields(value, "call", {"step", "fn"})) return;
    const json::Value* fn = json::member(value, "fn");
    const std::string* name = fn != nullptr ? std::get_if<std::string>(&fn->data) : nullptr;

    if (name == nullptr || name->empty()) {
      fail(std::format(R"(--drive line {}: step "call" needs a string field "fn")", line_));

      return;
    }

    if (const Outcome called = env_.script.runtime->call(*name); !called) {
      fail(std::format("script step {} (call {}): {}", step_, *name, called.error()));

      return;
    }

    *out_ << std::format(R"({{"type":"step","n":{},"step":{},"ok":true}})", step_,
                         tree::json_string("call " + *name))
          << '\n';
  }

  void state(const json::Value& value) {
    if (!only_fields(value, "state", {"step"})) return;
    const ScriptEnv& script = env_.script;

    script.document->update_layout(*script.font, script.size.width, script.size.height);
    const tree::Tree& tree = script.document->tree();
    const std::uint64_t hash = fnv1a(tree::dump_json(tree));

    const bool pending = script.document->pending_chunk_words() != 0 ||
                         script.document->buffer().write_cursor() > tree::kHeaderWords;

    const std::optional<Millis> next = script.runtime->next_timer();

    *out_
        << std::format(
               R"({{"type":"state","n":{},"treeHash":"{:016x}","nodes":{},"timers":{},"listeners":{},"clock":{},)"
               R"("nextTimer":{},"errors":{},"pendingBatch":{},"invariants":{}}})",
               step_, hash, tree.node_count(), script.runtime->timer_count(), listeners(tree),
               script.runtime->now(), next ? std::to_string(*next) : "null",
               script.runtime->error_count(), pending ? "true" : "false", invariants(tree))
        << '\n';
  }

  /** Nodes that listen for anything: what the engine will deliver an event to. */
  static std::size_t listeners(const tree::Tree& tree) {
    std::size_t count = 0;

    for (std::uint32_t slot = 0; slot < tree.slot_count(); ++slot) {
      const tree::Node* node = tree.node(slot);

      if (node != nullptr && node->listen_mask != 0) ++count;
    }

    return count;
  }

  /** The checking mode of the tree in a debug build, where it is cheap enough to run on every step;
   * null otherwise. */
  static std::string invariants(const tree::Tree& tree) {
#ifndef NDEBUG
    const std::string problem = tree.check_invariants();

    return problem.empty() ? "\"\"" : tree::json_string(problem);
#else
    static_cast<void>(tree);

    return "null";
#endif
  }

  DriveEnv env_;
  std::ostream* out_;
  std::size_t line_ = 0;
  std::size_t step_ = 0;
  std::size_t failed_ = 0;
};

}  // namespace

std::size_t run_drive(const DriveEnv& env) { return Drive(env).run(); }

}  // namespace scx::detail
