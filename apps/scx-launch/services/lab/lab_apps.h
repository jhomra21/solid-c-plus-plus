#pragma once

#include <filesystem>
#include <memory>

#include "apps.h"

namespace scx::launch_lab {

/**
 * Where the lab's apps come from, as `folder`/lab.json says. {"from":"system"} is the real source,
 * {"from":"folders"} (macOS) the real one on `folder`/apps, and {"from":"made","apps":[...]} a list
 * made up by the test, for what no computer has. `pauseMs` waits before each entry, so a list can
 * be interrupted. The file is read again for each list, so a test can change it in between.
 */
std::shared_ptr<launch::AppSource> lab_apps(std::filesystem::path folder);

}  // namespace scx::launch_lab
