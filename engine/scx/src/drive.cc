#include "drive.h"

#include <cmath>
#include <cstdint>
#include <filesystem>
#include <format>
#include <istream>
#include <optional>
#include <ostream>
#include <string>
#include <string_view>

#include "scx/core/json.h"
#include "scx/tree/dump.h"
#include "scx/tree/hit_test.h"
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

    if (known == nullptr || !own_step(*known, *parsed)) script_step(text);
  }

  /** The steps --drive has on top of the script's: state, text-work, call, hit, and snap without a
   * path. */
  bool own_step(const std::string& name, const json::Value& parsed) {
    if (name == "state") {
      state(parsed);
    } else if (name == "text-work") {
      text_work(parsed);
    } else if (name == "call") {
      call(parsed);
    } else if (name == "frame") {
      frame(parsed);
    } else if (name == "hit") {
      hit(parsed);
    } else if (name == "reload-check") {
      reload_check(parsed);
    } else if (name == "snap" && json::member(parsed, "path") == nullptr) {
      snap(parsed);
    } else {
      return false;
    }

    return true;
  }

  /** A boolean field that may be missing: its value or `fallback`; false (and an error line) when
   * it is there and not a boolean. */
  bool flag_field(const json::Value& value, std::string_view name, bool fallback, bool& out) {
    const json::Value* field = json::member(value, name);

    out = fallback;

    if (field == nullptr) return true;
    const bool* given = std::get_if<bool>(&field->data);

    if (given == nullptr) {
      fail(std::format(R"(--drive line {}: step "snap" field "{}" must be true or false)", line_,
                       name));

      return false;
    }

    out = *given;

    return true;
  }

  bool path_field(const json::Value& value, std::string_view name,
                  std::optional<std::filesystem::path>& out) {
    const json::Value* field = json::member(value, name);

    if (field == nullptr) return true;
    const std::string* text = std::get_if<std::string>(&field->data);

    if (text == nullptr || text->empty()) {
      fail(std::format(R"(--drive line {}: step "snap" field "{}" must be a path)", line_, name));

      return false;
    }

    out = std::filesystem::path(*text);

    return true;
  }

  void snap(const json::Value& value) {
    if (!only_fields(value, "snap", {"step", "cold", "cull", "png", "raw", "scene"})) return;
    SnapRequest request;

    if (!flag_field(value, "cold", false, request.cold) ||
        !flag_field(value, "cull", true, request.cull) || !path_field(value, "png", request.png) ||
        !path_field(value, "raw", request.raw) || !path_field(value, "scene", request.scene)) {
      return;
    }

    auto drawn = env_.script.frames->pixels(request);

    if (!drawn) {
      fail(std::format("script step {} (snap): {}", step_, drawn.error()));

      return;
    }

    *out_
        << std::format(
               R"({{"type":"snap","n":{},"sha256":"{}","size":[{},{}],"damage":"{}","batch":"{}","kept":{}{}}})",
               step_, drawn->sha256, drawn->size.width, drawn->size.height, drawn->damage,
               drawn->batch, drawn->kept ? "true" : "false", scene_member(drawn->scene))
        << '\n';
  }

  /** The reply's `scene` member, empty when the step wrote none. */
  static std::string scene_member(const std::optional<SceneCounts>& scene) {
    if (!scene) return {};

    return std::format(R"(,"scene":{{"rects":{},"glyphs":{},"runs":{}}})", scene->rects,
                       scene->glyphs, scene->runs);
  }

  /** A finite number field, for `hit`. */
  std::optional<float> number_field(const json::Value& value, std::string_view name) {
    const json::Value* field = json::member(value, name);
    const double* number = field != nullptr ? std::get_if<double>(&field->data) : nullptr;

    if (number == nullptr || !std::isfinite(*number)) {
      fail(std::format(R"(--drive line {}: step "hit" needs a finite number field "{}")", line_,
                       name));

      return std::nullopt;
    }

    return static_cast<float>(*number);
  }

  void hit(const json::Value& value) {
    if (!only_fields(value, "hit", {"step", "x", "y"})) return;
    const std::optional<float> x = number_field(value, "x");
    const std::optional<float> y = x ? number_field(value, "y") : std::nullopt;

    if (!x || !y) return;
    const ScriptEnv& script = env_.script;

    script.document->update_layout(*script.font, script.size.width, script.size.height);

    const auto found =
        tree::hit_test(script.document->tree(), script.document->live_slots(), *x, *y);

    const tree::Node* node = found ? script.document->tree().node(found->index) : nullptr;
    const std::string* key = node != nullptr ? node->props.str(tree::PropId::kKey) : nullptr;

    *out_ << std::format(R"({{"type":"hit","n":{},"x":{},"y":{},"key":{},"id":{}}})", step_, *x, *y,
                         key != nullptr ? tree::json_string(*key) : std::string("null"),
                         found ? std::to_string(found->id) : std::string("null"))
          << '\n';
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

  /** One frame at the clock's time, as a window runs it: the due timers run once, then the batch is
   * applied. A `wait` runs passes until nothing is due, so it cannot show what one frame does. */
  void frame(const json::Value& value) {
    if (!only_fields(value, "frame", {"step"})) return;

    if (const Outcome ran = env_.script.runtime->turn(); !ran) {
      fail(std::format("script step {} (frame): {}", step_, ran.error()));

      return;
    }

    *out_ << std::format(R"({{"type":"step","n":{},"step":"frame","ok":true}})", step_) << '\n';
  }

  static const char* poll_name(DevPoll poll) {
    switch (poll) {
      case DevPoll::kUnchanged:
        return "unchanged";
      case DevPoll::kRetry:
        return "retry";
      case DevPoll::kKept:
        return "kept";
      case DevPoll::kReloaded:
        break;
    }

    return "reloaded";
  }

  /** The window's --dev deadline, now: the same dev_poll, and the run adopts the new document. */
  void reload_check(const json::Value& value) {
    if (!only_fields(value, "reload-check", {"step"})) return;

    if (!env_.reload) {
      fail(std::format(R"(--drive line {}: step "reload-check" needs --dev and a JS app)", line_));

      return;
    }

    const ReloadReply reply = env_.reload();

    if (reply.document != nullptr) env_.script.document = reply.document;

    *out_ << std::format(
                 R"({{"type":"reload","n":{},"status":"{}","bundleBytes":{},"paint":"{}"}})", step_,
                 poll_name(reply.poll), reply.bundle_bytes,
                 env_.script.frames != nullptr ? env_.script.frames->paint_state()
                                               : std::string("none"))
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
    const std::optional<std::size_t> handlers = script.runtime->handler_count();

    *out_
        << std::format(
               R"({{"type":"state","n":{},"treeHash":"{:016x}","nodes":{},"timers":{},"listeners":{},"clock":{},)"
               R"("nextTimer":{},"errors":{},"pendingBatch":{},"invariants":{},"handlers":{},"jsEntries":{}}})",
               step_, hash, tree.node_count(), script.runtime->timer_count(), listeners(tree),
               script.runtime->now(), next ? std::to_string(*next) : "null",
               script.runtime->error_count(), pending ? "true" : "false", invariants(tree),
               handlers ? std::to_string(*handlers) : "null",
               handlers ? std::string("null") : std::to_string(script.runtime->js_entries()))
        << '\n';
  }

  /** What texts have cost since the start, so a test can see that an unchanged one is free. */
  void text_work(const json::Value& value) {
    if (!only_fields(value, "text-work", {"step"})) return;
    const ScriptEnv& script = env_.script;

    script.document->update_layout(*script.font, script.size.width, script.size.height);
    const tree::LayoutStats& layout = script.document->layout_stats();
    const text::TextCacheStats cache = script.font->cache_stats();

    *out_
        << std::format(
               R"({{"type":"text-work","n":{},"passes":{},"measures":{},"read":{},"misses":{},"hits":{},"evictions":{},"atlasResets":{}}})",
               step_, layout.passes, layout.measures, cache.texts_read, cache.misses, cache.hits,
               cache.evictions, cache.atlas_resets)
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
