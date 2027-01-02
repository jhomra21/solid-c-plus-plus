#pragma once

#include <array>
#include <cstddef>
#include <expected>
#include <filesystem>
#include <string>
#include <string_view>

#include "scx/services/service.h"

/** The launcher's own settings on the disk (plans/launcher-l1-design.md, 5.2). */
namespace scx::launch {

inline constexpr auto kStorageNames =
    std::to_array<std::string_view>({"settings", "usage", "apps"});

/** The most bytes one file holds. */
inline constexpr std::size_t kStorageLimit = std::size_t{1024} * 1024;

/**
 * Where the released launcher keeps its files: %LOCALAPPDATA%\Scx-launch, or
 * ~/Library/Application Support/Scx-launch. The system is asked, not the environment. The folder
 * may not exist yet.
 */
std::expected<std::filesystem::path, std::string> storage_folder();

/**
 * Adds the service `storage`: read(name) and write(name, text) for the names `settings`, `usage`
 * and `apps`. The files are JSON in `folder`, which is made at the first write.
 */
void add_storage(services::Registry& registry, std::filesystem::path folder);

}  // namespace scx::launch
