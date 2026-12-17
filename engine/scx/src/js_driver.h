#pragma once

#include <expected>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "driver.h"
#include "scx/js/runtime.h"
#include "scx/scx.h"

namespace scx::detail {

/** The dev watchdog's limit for this run in milliseconds, or zero: see engine/scx/README.md. */
std::size_t watchdog_limit(const Flags& flags);

/** The driver of a JS app: its JsApp, on the run's document and clock. */
std::expected<std::unique_ptr<Driver>, std::string> make_js_driver(
    const AppConfig& config, const DriverContext& context,
    std::vector<std::pair<std::string, js::Value>> launch);

}  // namespace scx::detail
