#pragma once

#include <cstdint>
#include <expected>
#include <filesystem>
#include <iosfwd>
#include <optional>
#include <string>
#include <variant>
#include <vector>

#include "app_runtime.h"
#include "flags.h"
#include "scx/core/geometry.h"
#include "scx/tree/schema.h"

namespace scx::detail {

/** A pointer step: down, up, or a down and an up, at a node's centre or at a point. */
struct PointerStep {
  enum class Action : std::uint8_t { kDown, kUp, kTap };

  Action action = Action::kTap;
  std::optional<std::string> key;
  std::optional<Point> at;
  /** The step must fail with a message containing this, and then the script goes on. */
  std::optional<std::string> expect_error;
  /** Taps whose records are all written before the handlers run once. */
  std::uint32_t burst = 1;
};

struct WaitStep {
  std::optional<Millis> ms;
  bool idle = false;
};

struct SnapStep {
  std::filesystem::path path;
};

struct TreeStep {
  std::filesystem::path path;
};

struct RectCheck {
  /** Window points with transforms applied, rather than the parent-relative layout rect. */
  bool window = false;
  Rect rect;
};

struct PropCheck {
  const tree::PropInfo* info = nullptr;
  std::variant<double, std::string> equals;
};

struct TextCheck {
  std::string text;
};

struct AssertStep {
  std::string key;
  std::variant<RectCheck, PropCheck, TextCheck> check;
  double tolerance = 0.001;
};

struct Step {
  /** 1-based, as a person counts the steps of the file. */
  std::size_t number = 0;
  std::variant<PointerStep, WaitStep, SnapStep, TreeStep, AssertStep> body;
};

struct ParsedScript {
  std::vector<Step> steps;
};

/** Reads and checks a script file completely. The error is one line naming `--script`. */
std::expected<ParsedScript, std::string> load_script(const std::filesystem::path& path);

/** Saves a frame of the current state as a PNG. Headless runs make the renderer on first use. */
class FrameSink {
 public:
  FrameSink() = default;
  FrameSink(const FrameSink&) = delete;
  FrameSink& operator=(const FrameSink&) = delete;
  FrameSink(FrameSink&&) = delete;
  FrameSink& operator=(FrameSink&&) = delete;
  virtual ~FrameSink() = default;

  virtual Outcome snap(const std::filesystem::path& path) = 0;
};

struct ScriptEnv {
  Runtime* runtime = nullptr;
  tree::Document* document = nullptr;
  text::FontEngine* font = nullptr;
  LogicalSize size;
  FrameSink* frames = nullptr;
  std::ostream* out = nullptr;
};

/** Runs the steps in order and stops at the first one that fails. The error names the step. */
Outcome run_script(const ParsedScript& script, const ScriptEnv& env);

}  // namespace scx::detail
