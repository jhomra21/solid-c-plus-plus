#pragma once

#include <expected>
#include <string>
#include <string_view>

namespace scx::planted {

/**
 * Faults a test can plant in the engine (tear T1, D-63). A build made with SCX_PLANTED_BUGS (the
 * debug and sanitizer presets, never a release one) reads SCX_PLANT_BUG=<name> once and
 * active(name) is then true for that name only. Any other build has no code for it: active() is a
 * constant false and the optimizer removes the fault.
 */
inline constexpr std::string_view kLayoutNegativeTextHeight = "layout-negative-text-height";
inline constexpr std::string_view kDumpTextWidth = "dump-text-width";

#ifdef SCX_PLANTED_BUGS
bool active(std::string_view name);
#else
constexpr bool active(std::string_view /*name*/) { return false; }
#endif

/**
 * Checks SCX_PLANT_BUG at the start of a run: empty or unset is fine; a name no plant has, or any
 * name in a build that has no planted bugs, is an error (a plant run must never pass because the
 * fault was not there).
 */
std::expected<void, std::string> check_environment();

}  // namespace scx::planted
