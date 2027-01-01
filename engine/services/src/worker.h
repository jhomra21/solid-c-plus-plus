#pragma once

#include <memory>

#include "call_queue.h"
#include "scx/services/outbox.h"

namespace scx::services {

/** Runs one call: parses its arguments, runs the method, and turns what it threw into a failure. */
Reply run_job(const Job& job, const CancelToken& cancel);

/**
 * The service thread's whole life: takes calls until the queue is finished and empty. It holds the
 * two queues and nothing else of the app, so it can outlive everything but them.
 */
void run_worker(const std::shared_ptr<CallQueue>& calls, const std::shared_ptr<Outbox>& outbox);

}  // namespace scx::services
