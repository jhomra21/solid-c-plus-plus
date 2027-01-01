#pragma once

#include <cstddef>
#include <cstdint>
#include <expected>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "scx/core/clock.h"
#include "scx/core/color.h"
#include "scx/tree/builder.h"

namespace scx::services {
class Registry;
}  // namespace scx::services

namespace scx {

/** A size in logical points. */
struct LogicalSize {
  float width = 0;
  float height = 0;
};

/** One face the app draws with: a file name under the font directory and its CSS weight. */
struct FontEntry {
  std::string file;
  std::uint32_t weight = 400;
};

namespace detail {

/**
 * What a running app shares with its handlers: whether state changed, a failure a handler hit, and
 * the timers. It lives as long as the app and handlers keep a pointer to it.
 */
struct CxCore {
  struct Timer {
    Millis due = 0;
    std::uint64_t seq = 0;
    // PERF: std::function is fine here: one call per timer fired.
    std::function<void()> run;
  };

  /** A handler or timer changed the state since the view last ran. */
  bool dirty = false;
  /** True while `view` runs. State must not change then. */
  bool in_view = false;
  /** The first failure a handler hit (state changed inside view); the runtime reports it. */
  std::string error;
  const Clock* clock = nullptr;
  std::vector<Timer> timers;
  std::uint64_t next_seq = 0;

  void fail(std::string message);
  void add_timer(Millis delay, std::function<void()> run);
  /** When the earliest timer is due. */
  std::optional<Millis> next_due() const;
  /** Removes and returns the earliest timer due at or before `now`; empty when none is. */
  std::function<void()> take_due(Millis now);
};

/** A running app with its State type erased: the runtime drives it through this. */
class AppInstance {
 public:
  AppInstance() = default;
  AppInstance(const AppInstance&) = delete;
  AppInstance& operator=(const AppInstance&) = delete;
  AppInstance(AppInstance&&) = delete;
  AppInstance& operator=(AppInstance&&) = delete;
  virtual ~AppInstance() = default;

  /** Calls the view on the current state. Clears `core.dirty` first. */
  virtual tree::Element render() = 0;
  /** Runs the app's start function (timers the app wants from the beginning). */
  virtual void start() = 0;

  CxCore core;
};

class Driver;
struct DriverContext;

/** Everything the runner needs from an app, with the app's State type erased. */
struct AppConfig {
  std::string name;
  std::string title;
  /** The size --snap renders at, and the window's size when window_size is not set. */
  LogicalSize snap_size{.width = 800, .height = 500};
  std::optional<LogicalSize> window_size;
  Color background;
  std::vector<FontEntry> fonts;
  std::vector<std::string> scenes;
  /** A mistake made while describing the app, reported by run_config as a failure. */
  std::string error;
  /** A new app in the named scene's state. An empty name selects the default scene. */
  std::function<std::unique_ptr<AppInstance>(std::string_view)> make_app;

  /** A JS app (JsAppSpec): the runner drives it through `make_driver` instead of `make_app`. */
  bool js = false;
  /** The side of the glyph atlas in pixels; --atlas-side overrides it. */
  std::uint32_t atlas_side = 512;
  /** The op buffer's size in words and the string area's in bytes. Zero: the engine's default. */
  std::size_t op_words = 0;
  std::size_t string_bytes = 0;
  /** The global function of the app's host-driven update. Empty: none. */
  std::string update_function;
  /** The app script that sits next to the executable; --bundle overrides it. */
  std::filesystem::path bundle;
  /** Adds a JS app's services (JsAppSpec::services). */
  // PERF: std::function is fine here: one call per run.
  std::function<void(services::Registry&)> services;
  // PERF: std::function is fine here: one call per run.
  std::function<std::expected<std::unique_ptr<Driver>, std::string>(const DriverContext&)>
      make_driver;
};

/** The runner behind scx::run: flags, startup, the windowed loop and the headless path. */
int run_config(const AppConfig& config, int argc, char** argv);

}  // namespace detail

/**
 * What a view and its handlers can do besides read the state, as in Rune's `Cx`. A handler is a
 * function that changes the state; after it runs the runtime calls the view again and the tree
 * follows. Many changes in one frame cost one view call.
 */
template <typename State>
class Cx {
 public:
  Cx(detail::CxCore* core, State* state) : core_(core), state_(state) {}

  /**
   * A press handler for `Element::on_press`: `el().on_press(cx.handler([](State& s) { ... }))`.
   * It changes the state; the view is not allowed to (calling it from inside the view fails the
   * run with "state changed inside view").
   */
  tree::PressHandler handler(std::function<void(State&)> change) const {
    return PressCall{.core = core_, .state = state_, .change = std::move(change)};
  }

  /**
   * Runs `change` once the clock reaches now + delay_ms. From a handler or the start function
   * only: a timer set inside the view fails the run.
   */
  void after(Millis delay_ms, std::function<void(State&)> change) const {
    if (core_->in_view) {
      core_->fail("a timer was set inside view");

      return;
    }

    core_->add_timer(delay_ms,
                     TimerCall{.core = core_, .state = state_, .change = std::move(change)});
  }

 private:
  /** What a press handler is: a named callable, so the handler owns its parts plainly. */
  struct PressCall {
    detail::CxCore* core;
    State* state;
    std::function<void(State&)> change;

    void operator()() const {
      if (core->in_view) {
        core->fail("state changed inside view");

        return;
      }

      change(*state);
      core->dirty = true;
    }
  };

  struct TimerCall {
    detail::CxCore* core;
    State* state;
    std::function<void(State&)> change;

    void operator()() const {
      change(*state);
      core->dirty = true;
    }
  };

  detail::CxCore* core_;
  State* state_;
};

namespace detail {

/** The typed half of an AppInstance: the state, the view and the Cx they share. */
template <typename State>
class TypedApp final : public AppInstance {
 public:
  using View = std::function<tree::Element(const State&, const Cx<State>&)>;
  using Start = std::function<void(State&, const Cx<State>&)>;

  TypedApp(State initial, View view, Start start)
      : state_(std::move(initial)),
        cx_(&core, &state_),
        view_(std::move(view)),
        start_(std::move(start)) {}

  tree::Element render() override {
    core.dirty = false;
    core.in_view = true;
    tree::Element element = view_(state_, cx_);

    core.in_view = false;

    return element;
  }

  void start() override {
    if (start_) start_(state_, cx_);
  }

 private:
  State state_;
  Cx<State> cx_;
  View view_;
  Start start_;
};

}  // namespace detail

/**
 * What an app is: its state, a view of that state and named scenes (a scene is a change to the
 * initial state, applied before the view runs). Chain the setters on a temporary, in the style of
 * Rune's AppSpec, and hand it to run(). The view runs again after every handler that changed the
 * state.
 */
template <typename State>
class AppSpec {
 public:
  explicit AppSpec(std::string name, State initial = State())
      : name_(std::move(name)), title_(name_), initial_(std::move(initial)) {}

  /** The window title. Default: the app's name. */
  AppSpec& title(std::string value) {
    title_ = std::move(value);

    return *this;
  }

  /** The size in points of --snap, and of the window unless window_size() says otherwise. */
  AppSpec& size(float width, float height) {
    snap_size_ = {.width = width, .height = height};

    return *this;
  }

  AppSpec& window_size(float width, float height) {
    window_size_ = LogicalSize{.width = width, .height = height};

    return *this;
  }

  AppSpec& background(const Color& color) {
    background_ = color;

    return *this;
  }

  /** A font file in the font directory (assets/fonts, or --font-dir) with its CSS weight. */
  AppSpec& font(std::string file, std::uint32_t weight) {
    fonts_.push_back({.file = std::move(file), .weight = weight});

    return *this;
  }

  /** The view of the state, as in Rune: called again whenever a handler changed the state. */
  AppSpec& view(std::function<tree::Element(const State&, const Cx<State>&)> function) {
    view_ = std::move(function);

    return *this;
  }

  /** A view that needs no Cx. */
  AppSpec& view(std::function<tree::Element(const State&)> function) {
    view_ = PlainView{.function = std::move(function)};

    return *this;
  }

  /** Runs once after the first view, to set up timers. Not run by --list-scenes. */
  AppSpec& on_start(std::function<void(State&, const Cx<State>&)> function) {
    start_ = std::move(function);

    return *this;
  }

  /** A named scene. The first one is the default. An empty or repeated name makes run() fail. */
  AppSpec& scene(std::string name, std::function<void(State&)> change) {
    if (name.empty() || find_scene(name) != nullptr) {
      error_ = "scene name \"" + name + "\" is empty or already used";
    } else {
      scenes_.emplace_back(std::move(name), std::move(change));
    }

    return *this;
  }

  detail::AppConfig lower() const {
    detail::AppConfig config{
        .name = name_,
        .title = title_,
        .snap_size = snap_size_,
        .window_size = window_size_,
        .background = background_,
        .fonts = fonts_,
        .error = error_,
    };

    for (const auto& entry : scenes_) config.scenes.push_back(entry.first);

    if (view_) {
      config.make_app = [model = *this](std::string_view scene) {
        State state = model.initial_;
        const auto* change = scene.empty() ? model.default_scene() : model.find_scene(scene);

        if (change != nullptr) (*change)(state);

        return std::unique_ptr<detail::AppInstance>(
            std::make_unique<detail::TypedApp<State>>(std::move(state), model.view_, model.start_));
      };
    }

    return config;
  }

 private:
  using SceneEntry = std::pair<std::string, std::function<void(State&)>>;

  struct PlainView {
    std::function<tree::Element(const State&)> function;

    tree::Element operator()(const State& state, const Cx<State>& /*cx*/) const {
      return function(state);
    }
  };

  const std::function<void(State&)>* find_scene(std::string_view name) const {
    for (const SceneEntry& entry : scenes_) {
      if (entry.first == name) return &entry.second;
    }

    return nullptr;
  }

  const std::function<void(State&)>* default_scene() const {
    return scenes_.empty() ? nullptr : &scenes_.front().second;
  }

  std::string name_;
  std::string title_;
  std::string error_;
  LogicalSize snap_size_{.width = 800, .height = 500};
  std::optional<LogicalSize> window_size_;
  Color background_;
  std::vector<FontEntry> fonts_;
  State initial_;
  detail::TypedApp<State>::View view_;
  detail::TypedApp<State>::Start start_;
  std::vector<SceneEntry> scenes_;
};

/**
 * Runs an app the way its flags say (engine/scx/README.md): a window, or with --snap, --tree or
 * --list-scenes no window at all. Returns the process exit code: 0, 1 for a failure while running,
 * 2 for a request it cannot honor.
 */
template <typename State>
int run(const AppSpec<State>& spec, int argc, char** argv) {
  return detail::run_config(spec.lower(), argc, argv);
}

}  // namespace scx
