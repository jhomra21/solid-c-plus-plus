#pragma once

#include <memory>

#include "dev_watch.h"
#include "driver.h"
#include "runner.h"
#include "scx/tree/document.h"

namespace scx::detail {

/** What one look at the bundle came to. */
enum class DevPoll : std::uint8_t {
  /** The bundle was not written again (or does not exist): nothing was tried. */
  kUnchanged,
  /** The bundle could not be read: nothing changed, look again. */
  kRetry,
  /** The new bundle failed (one report was printed): the old app still runs. */
  kKept,
  /** The new app runs on `fresh`: the caller adopts that document. */
  kReloaded,
};

struct DevCheck {
  DevPoll poll = DevPoll::kUnchanged;
  /** The new app's document, when `poll` is kReloaded. */
  std::unique_ptr<tree::Document> fresh;
};

/**
 * What --dev does when its deadline looks at the bundle (D-61), whether the deadline is the
 * window's or a `reload-check` step of --drive: a changed bundle is a reload into a fresh document
 * of the run's sizes, and the stamp is accepted unless the bundle could not be read. The window and
 * the drive loop each adopt the document it returns, so there is one place that decides.
 */
DevCheck dev_poll(DevWatch& dev, Driver& runtime, const DocumentSizes& sizes);

/** The old document after a reload: freed, except under the T4 plants that keep it alive on
 * purpose. */
void retire_document(std::unique_ptr<tree::Document> old);

}  // namespace scx::detail
