#pragma once

#include <cstdint>
#include <expected>
#include <filesystem>
#include <iosfwd>
#include <optional>
#include <string>

#include "driver.h"
#include "scx/core/geometry.h"
#include "scx/script_machine.h"
#include "scx/scx.h"
#include "scx/tree/document.h"

namespace scx::detail {

using script::ParsedScript;

/** Reads and checks a script file completely. The error is one line naming `--script`. */
std::expected<ParsedScript, std::string> load_script(const std::filesystem::path& path);

/** What --drive's `snap` step asks of a frame (engine/scx/README.md, rows 36 to 44). */
struct SnapRequest {
  /** Forget the kept frame first: the draw is a first frame (whole damage, batch rebuilt). */
  bool cold = false;
  bool cull = true;
  std::optional<std::filesystem::path> png;
  std::optional<std::filesystem::path> raw;
  /** The scene file of the drawn frame (scene_file.h). */
  std::optional<std::filesystem::path> scene;
};

/** What paint counted in the frame whose scene file was written. */
struct SceneCounts {
  std::uint32_t rects = 0;
  std::uint32_t glyphs = 0;
  std::uint32_t runs = 0;
};

/** What a snapshot found: the pixels' hash and which path drew them. */
struct SnapReply {
  std::string sha256;
  PixelSize size;
  /** "whole", "incremental" or "full": how the frame was compared with the kept one. */
  std::string damage;
  /** "none", "rebuilt", "patched" or "reused": what the batched scene did. */
  std::string batch;
  /** A frame was kept from before, so the compare had something to compare with. */
  bool kept = false;
  /** Set when the request asked for a scene file. */
  std::optional<SceneCounts> scene;
};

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
  /**
   * What the frame renderer's kept state points at, for --drive's `state`: "none" before any
   * frame, "current" when it is the app's document, "detached" after a reload until the next frame,
   * "stale" when it is another document (a reload left it behind).
   */
  virtual std::string paint_state() const { return "none"; }
  /** Draws the frame as a capture and hashes the pixels read back (never a window). */
  virtual std::expected<SnapReply, std::string> pixels(const SnapRequest& request) = 0;
};

struct ScriptEnv {
  Driver* runtime = nullptr;
  tree::Document* document = nullptr;
  text::FontEngine* font = nullptr;
  LogicalSize size;
  FrameSink* frames = nullptr;
  std::ostream* out = nullptr;
};

/** Runs the steps in order with the one script machine and stops at the first that fails. */
Outcome run_script(const ParsedScript& script, const ScriptEnv& env);

}  // namespace scx::detail
