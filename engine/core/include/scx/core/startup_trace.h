#pragma once

#include <string_view>

/**
 * Startup timing, off unless SCX_TRACE_STARTUP=1 (D-41). Every call is a no-op then, so the marks
 * can stay in the code. The clock starts at the operating system's process creation time, so the
 * time before main (loader, CRT, static initializers) is counted.
 *
 * How this can mislead, and what stops it:
 * - Marks from two threads interleave: each mark takes a mutex, and the report sorts by time.
 * - A name marked twice (every frame passes the same code): only the first mark of a name is kept.
 * - The report is printed once, to stderr, as one JSON line; later marks and reports are ignored.
 * - The creation time and the clock are read together at load, so `pre_main_ms` is accurate to
 *   about the tick of the system clock (under 1 ms on Windows).
 */
namespace scx::startup {

/** True when SCX_TRACE_STARTUP=1. */
bool enabled();

/** Records the time of the first call with this name. */
void mark(std::string_view name);

/** A string printed in the report, such as the backend. The last value for a key wins. */
void tag(std::string_view key, std::string_view value);

/** Prints {"type":"startup","tags":{..},"pre_main_ms":..,"marks":[[name,ms],..],"total_ms":..}. */
void report();

}  // namespace scx::startup
