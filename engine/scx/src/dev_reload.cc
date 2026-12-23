#include "dev_reload.h"

#include <utility>
#include <vector>

#include "scx/core/planted.h"

namespace scx::detail {

DevCheck dev_poll(DevWatch& dev, Driver& runtime, const DocumentSizes& sizes) {
  if (!dev.bundle_changed()) return {};

  auto fresh = std::make_unique<tree::Document>(sizes.op_words, sizes.string_bytes);

  switch (runtime.reload(*fresh)) {
    case ReloadStatus::kRetry:
      // Not accepted: the next look tries again.
      return {.poll = DevPoll::kRetry, .fresh = nullptr};
    case ReloadStatus::kKept:
      dev.accept();

      // A reload that failed still swaps in the empty document.
      if (planted::active(planted::kFailedReloadDropsTree)) {
        return {.poll = DevPoll::kReloaded, .fresh = std::move(fresh)};
      }

      return {.poll = DevPoll::kKept, .fresh = nullptr};
    case ReloadStatus::kReloaded:
      dev.accept();

      return {.poll = DevPoll::kReloaded, .fresh = std::move(fresh)};
  }

  return {};
}

void retire_document(std::unique_ptr<tree::Document> old) {
  if (planted::active(planted::kReloadKeepsOldTimers) ||
      planted::active(planted::kFailedReloadDropsTree)) {
    // The old app (or its session) still writes to this document: it must outlive them.
    static std::vector<std::unique_ptr<tree::Document>> kept;

    kept.push_back(std::move(old));
  }
}

}  // namespace scx::detail
