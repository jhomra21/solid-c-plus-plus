#pragma once

#include <expected>
#include <filesystem>
#include <iosfwd>
#include <string>

#include "driver.h"
#include "scx/script_machine.h"
#include "scx/scx.h"
#include "scx/tree/document.h"

namespace scx::detail {

using script::ParsedScript;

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
