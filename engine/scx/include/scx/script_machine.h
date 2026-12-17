#pragma once

#include <cstddef>
#include <cstdint>
#include <expected>
#include <filesystem>
#include <iosfwd>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

#include "scx/core/clock.h"
#include "scx/core/geometry.h"
#include "scx/tree/document.h"
#include "scx/tree/pointer_router.h"
#include "scx/tree/schema.h"

namespace scx::script {

/** A point in window logical points. */
struct Point {
  float x = 0;
  float y = 0;
};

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

/**
 * Parses and checks a script completely. `origin` names the script in a message about the JSON
 * itself (`--script path`); a message about a step starts with `--script step N`.
 */
std::expected<ParsedScript, std::string> parse_script(std::string_view text,
                                                      std::string_view origin);

/** How far a host call got: finished, or started and left for the caller to finish. */
enum class Progress : std::uint8_t { kDone, kPending };

using StepResult = std::expected<Progress, std::string>;

/**
 * What the machine needs from the app it drives. The native runner's host does each call to the
 * end and answers kDone. The WebAssembly host cannot: the page runs the app's JS and its
 * microtasks, and the GPU readback finishes only after the module returns. So it records what it
 * needs, answers kPending, and the page does it and resumes the machine.
 */
class ScriptHost {
 public:
  ScriptHost() = default;
  ScriptHost(const ScriptHost&) = delete;
  ScriptHost& operator=(const ScriptHost&) = delete;
  ScriptHost(ScriptHost&&) = delete;
  ScriptHost& operator=(ScriptHost&&) = delete;
  virtual ~ScriptHost() = default;

  virtual tree::Document& document() = 0;
  /** Lays the tree out at the window's size. */
  virtual void layout() = 0;
  virtual float width() const = 0;
  virtual float height() const = 0;
  /** The clock a pointer record is stamped with, in whole milliseconds. */
  virtual std::uint32_t now_ms() const = 0;

  /** Writes the records to the event buffer, and has the app handle them. */
  virtual StepResult input(std::span<const tree::PointerInput> inputs) = 0;
  /** Moves the clock forward and runs the timers that fall due. */
  virtual StepResult wait(Millis ms) = 0;
  /** Runs what is due now, and what that sets, until nothing is. */
  virtual StepResult wait_idle() = 0;
  /** Draws the current state to a picture at `path`. May be pending (a GPU readback). */
  virtual StepResult snap(const std::filesystem::path& path) = 0;
  /** Writes the tree dump to `path`; the tree is laid out already. */
  virtual StepResult write_tree(const std::filesystem::path& path) = 0;
};

/**
 * The one script interpreter (Phase 2 M5). It runs a ParsedScript step by step against a
 * ScriptHost, and a step may stay pending until the caller resumes it. So the same steps run in
 * the native headless runner (which never pends) and in the browser (which pends on every step
 * that waits for the app's JS or for a capture). The caller loops on next().
 */
class ScriptMachine {
 public:
  enum class State : std::uint8_t {
    /** A step finished; call next() again. */
    kRan,
    /** A step waits for the host's caller; call resume(), or next(), which resumes it as done. */
    kPending,
    /** Every step ran. */
    kFinished,
    /** A step failed; error() says which and why. */
    kFailed,
  };

  /** `script` and `host` must outlive the machine. `out` gets one JSON line per finished step. */
  ScriptMachine(const ParsedScript& script, ScriptHost& host, std::ostream* out);

  /** Runs the next step, or finishes the pending one as done. */
  State next();

  /** Finishes the pending step; `error` is what the app reported while it ran it, if anything. */
  State resume(const std::optional<std::string>& error);

  const std::string& error() const { return error_; }
  /** The step the machine is on (the pending one, or the next to run), 0-based. */
  std::size_t index() const { return index_; }

 private:
  StepResult run_step(const Step& step);
  StepResult run_body(const PointerStep& step);
  StepResult run_body(const WaitStep& step);
  StepResult run_body(const SnapStep& step);
  StepResult run_body(const TreeStep& step);
  StepResult run_body(const AssertStep& step);

  std::expected<Point, std::string> centre_of(const std::string& key) const;
  StepResult press(const PointerStep& step);
  State fail(const Step& step, const std::string& message);
  State complete(const Step& step);

  const ParsedScript* script_;
  ScriptHost* host_;
  std::ostream* out_;
  std::size_t index_ = 0;
  bool pending_ = false;
  bool failed_ = false;
  std::string error_;
};

}  // namespace scx::script
