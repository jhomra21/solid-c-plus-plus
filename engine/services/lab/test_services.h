#pragma once

#include "scx/services/service.h"

namespace scx::services_lab {

/**
 * Adds the services the tests call. `test` and `other` run on the service thread, `testframe` on
 * the frame thread. Most of them misbehave in one way: see each method in test_services.cc.
 */
void add_services(services::Registry& registry);

}  // namespace scx::services_lab
