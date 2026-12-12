#pragma once

#include "scx/js/runtime.h"

namespace scx::js_v8 {

/** Starts V8 on the first call, counts one more live runtime. */
js::Result<void> acquire_platform();

/** Counts one runtime fewer. */
void release_platform();

}  // namespace scx::js_v8
