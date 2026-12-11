#include "scx/core/version.h"

#include <string_view>

namespace scx {

namespace {

constexpr std::string_view kVersion = "0.0.0";

}  // namespace

std::string_view version() { return kVersion; }

}  // namespace scx
