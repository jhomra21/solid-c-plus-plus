#pragma once

#include <cstddef>
#include <iosfwd>

#include "script.h"

namespace scx::detail {

/** What --drive runs against: the script environment (its `out` takes the step lines) and the
 * stream the steps come from. */
struct DriveEnv {
  ScriptEnv script;
  std::istream* in = nullptr;
};

/**
 * --drive (engine/scx/README.md): reads one step per line, runs it and writes one JSON line to
 * `script.out`, flushed before the next read. A script step goes through the one ScriptMachine
 * (run_script); `state` and `call` are the two extra steps. A step that fails writes an `error`
 * line and the run goes on. Returns how many steps failed.
 */
std::size_t run_drive(const DriveEnv& env);

}  // namespace scx::detail
