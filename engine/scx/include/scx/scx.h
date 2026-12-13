#pragma once

#include <cstdint>
#include <functional>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "scx/core/color.h"
#include "scx/tree/builder.h"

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
  /** The scene's tree, built from the app's state once. Empty selects the default scene. */
  std::function<tree::Element(std::string_view)> build;
};

/** The runner behind scx::run: flags, startup, the windowed loop and the headless path. */
int run_config(const AppConfig& config, int argc, char** argv);

}  // namespace detail

/**
 * What an app is: its state, a view of that state and named scenes (a scene is a change to the
 * initial state, applied before the view runs). Chain the setters on a temporary, in the style of
 * Rune's AppSpec, and hand it to run(). The view is called once per run in M1.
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

  AppSpec& view(std::function<tree::Element(const State&)> function) {
    view_ = std::move(function);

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
      config.build = [model = *this](std::string_view scene) {
        State state = model.initial_;
        const auto* change = scene.empty() ? model.default_scene() : model.find_scene(scene);

        if (change != nullptr) (*change)(state);

        return model.view_(state);
      };
    }

    return config;
  }

 private:
  using SceneEntry = std::pair<std::string, std::function<void(State&)>>;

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
  std::function<tree::Element(const State&)> view_;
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
