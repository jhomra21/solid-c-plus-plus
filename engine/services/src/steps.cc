#include "steps.h"

namespace scx::services {

#ifdef SCX_PLANTED_BUGS

namespace {

StepWatcher& watcher() {
  static StepWatcher current = nullptr;

  return current;
}

}  // namespace

void watch_steps(StepWatcher next) { watcher() = next; }

void reach(Step step, CallKey key) {
  if (const StepWatcher watch = watcher(); watch != nullptr) watch(step, key);
}

#endif

}  // namespace scx::services
