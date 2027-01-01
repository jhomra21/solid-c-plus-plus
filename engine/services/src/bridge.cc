#include "scx/services/bridge.h"

#include <cstdio>
#include <iostream>
#include <string>
#include <system_error>
#include <utility>

#include "call_queue.h"
#include "scx/core/planted.h"
#include "steps.h"
#include "worker.h"
#include "worker_host.h"

namespace scx::services {

namespace {

/** How long the calls that wait at the end of a run, and the end of their thread, may take. */
constexpr std::chrono::seconds kShutdownLimit{1};

/** The exit code of a run that ends inside a destructor because a call hangs. */
constexpr int kExitFailed = 1;

}  // namespace

Bridge::Bridge(Registry registry, Now now)
    : registry_(std::move(registry)),
      now_(now),
      calls_(std::make_shared<CallQueue>()),
      outbox_(std::make_shared<Outbox>()) {}

Bridge::~Bridge() {
  try {
    shutdown();
    finish(kExitFailed);
  } catch (...) {
    // The thread could not be ended, and it must not run on without its owner.
    end_process(kExitFailed);
  }
}

bool Bridge::start_thread() {
  if (thread_ != nullptr) return true;

  if (planted::active(planted::kServiceNoThread)) return false;

  try {
    thread_ = std::make_unique<WorkerThread>(
        [calls = calls_, outbox = outbox_] { run_worker(calls, outbox); });
  } catch (const std::system_error&) {
    return false;
  }

  thread_started_ = true;

  return true;
}

Refusal Bridge::call(const Request& request) {
  if (closing_) return Refusal::kClosing;

  if (request.arguments.size() > kMaxTextBytes) return Refusal::kArgumentsTooLarge;

  if (!registry_.has_service(request.service)) return Refusal::kUnknownService;
  auto method = registry_.find(request.service, request.method);

  if (!method) return Refusal::kUnknownMethod;

  if (live_.size() >= kMaxWaitingCalls) return Refusal::kTooManyCalls;

  return queue(request, std::move(method));
}

Refusal Bridge::queue(const Request& request, std::shared_ptr<const MethodEntry> method) {
  const bool on_worker = method->lane == Lane::kWorker;

  if (on_worker && !start_thread()) return Refusal::kUnavailable;

  Live live;

  if (on_worker) live.due = now_() + method->deadline;

  Job job{
      .key = request.key,
      .method = std::move(method),
      .arguments = std::string(request.arguments),
  };

  // Before the job is in the queue: the thread may answer at once.
  outbox_->expect(request.key);

  if (!on_worker) {
    frame_jobs_.push_back(std::move(job));
  } else if (!calls_->push(std::move(job))) {
    outbox_->forget(request.key);

    return Refusal::kBusy;
  }

  live_.insert_or_assign(request.key, live);
  ++call_count_;
  reach(Step::kQueued, request.key);

  return Refusal::kNone;
}

void Bridge::cancel(CallKey key) {
  if (live_.erase(key) == 0) return;
  outbox_->forget(key);
  reach(Step::kForgotten, key);
  calls_->cancel(key);
  std::erase_if(frame_jobs_, [key](const Job& job) { return job.key == key; });
}

void Bridge::close_session(SessionId session) {
  if (planted::active(planted::kServiceAnswerCrossesReload)) return;
  std::erase_if(live_, [session](const auto& entry) { return entry.first.session == session; });
  outbox_->forget_session(session);
  reach(Step::kForgotten, {.session = session});

  // At the end of a run the calls that wait still run (shutdown), whoever asked for them.
  if (closing_) return;
  calls_->cancel_session(session);
  std::erase_if(frame_jobs_, [session](const Job& job) { return job.key.session == session; });
}

bool Bridge::ready() const {
  // No call, no lock: an app that uses no service pays this one look.
  if (live_.empty()) return false;

  if (!frame_jobs_.empty() || !outbox_->empty()) return true;
  const auto due = next_due();

  return due && *due <= now_();
}

std::optional<Provider::Clock::time_point> Bridge::next_due() const {
  std::optional<Clock::time_point> earliest;

  for (const auto& [key, live] : live_) {
    if (live.due && (!earliest || *live.due < *earliest)) earliest = live.due;
  }

  return earliest;
}

void Bridge::run_frame_jobs() {
  for (const Job& job : std::exchange(frame_jobs_, {})) {
    outbox_->answer_here(job.key, run_job(job, CancelToken()));
  }
}

void Bridge::expire(Clock::time_point now) {
  for (const auto& [key, live] : live_) {
    if (!live.due || *live.due > now) continue;

    // An answer that is in the outbox already came in time: then this one is the one dropped.
    const Reply late =
        std::unexpected(Failure{.code = "timeout", .message = "the call took too long"});

    if (!outbox_->answer_here(key, late)) continue;
    reach(Step::kTimedOut, key);
    calls_->time_out(key);
    reach(Step::kMarked, key);
  }
}

std::vector<Item> Bridge::take() {
  run_frame_jobs();
  expire(now_());
  std::vector<Item> items = outbox_->take();

  for (const Item& item : items) live_.erase(item.key);

  return items;
}

void Bridge::shutdown() {
  if (std::exchange(closing_, true)) return;
  run_frame_jobs();

  if (thread_ != nullptr) {
    calls_->finish();
    reach(Step::kFinishing, CallKey());

    if (thread_->join_within(kShutdownLimit)) {
      thread_.reset();
    } else {
      calls_->abandon();
      stuck_ = true;
    }
  }

  reach(Step::kClosing, CallKey());
  outbox_->close();
}

int Bridge::finish(int code) const {
  if (!stuck_) return code;
  std::cout.flush();
  std::cerr.flush();
  std::fflush(stdout);
  end_process(code);
}

BridgeStats Bridge::stats() const {
  return {.thread = thread_started_, .calls = call_count_, .late = outbox_->dropped()};
}

}  // namespace scx::services
