#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <iosfwd>

#include "dev_reload.h"
#include "script.h"

namespace scx::detail {

/** What a `reload-check` step came to: the poll, the document the run now has (a reload swaps it)
 * and the size of the bundle file the check looked at. */
struct ReloadReply {
  DevPoll poll = DevPoll::kUnchanged;
  tree::Document* document = nullptr;
  std::uint64_t bundle_bytes = 0;
};

/** What --drive runs against: the script environment (its `out` takes the step lines) and the
 * stream the steps come from. */
struct DriveEnv {
  ScriptEnv script;
  std::istream* in = nullptr;
  /** What the window's --dev deadline does, now (dev_poll); empty without --dev or without a JS
   * app. */
  std::function<ReloadReply()> reload;
};

/**
 * --drive (engine/scx/README.md): reads one step per line, runs it and writes one JSON line to
 * `script.out`, flushed before the next read. A script step goes through the one ScriptMachine
 * (run_script); `state`, `call`, `frame`,
 * `hit`, `snap` and `reload-check` are the extra steps. A step that
 * fails writes an `error` line and the run goes on. Returns how many steps failed.
 */
std::size_t run_drive(const DriveEnv& env);

}  // namespace scx::detail
