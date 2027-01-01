#include "worker.h"

#include <exception>
#include <optional>
#include <utility>

#include "scx/core/json.h"
#include "steps.h"
#include "worker_host.h"

namespace scx::services {

Reply run_job(const Job& job, const CancelToken& cancel) {
  try {
    const auto parsed = json::parse(job.arguments);

    if (!parsed) {
      return std::unexpected(Failure{
          .code = "bad_arguments",
          .message = "the arguments are not JSON: " + parsed.error().message,
      });
    }

    const auto* arguments = std::get_if<json::Array>(&parsed->data);

    if (arguments == nullptr) {
      return std::unexpected(
          Failure{.code = "bad_arguments", .message = "the arguments are not a list"});
    }

    return job.method->run(*arguments, cancel);
  } catch (const std::exception& error) {
    return std::unexpected(Failure{.code = "internal", .message = error.what()});
  } catch (...) {
    return std::unexpected(Failure{.code = "internal", .message = "the method threw"});
  }
}

void run_worker(const std::shared_ptr<CallQueue>& calls, const std::shared_ptr<Outbox>& outbox) {
  with_thread_setup([&] {
    reach(Step::kStarted, CallKey());

    while (!calls->done()) {
      std::optional<Job> job = calls->next();

      if (!job) {
        reach(Step::kIdle, CallKey());
        calls->wait_for_work();
        reach(Step::kWoke, CallKey());
        continue;
      }

      reach(Step::kTook, job->key);

      // The answer is put in after the call is over, so JS that reads it finds the thread free.
      with_call_setup([&] {
        const Reply reply = run_job(*job, CancelToken(calls, job->key));

        reach(Step::kReturned, job->key);
        calls->ran();
        reach(Step::kFree, job->key);
        outbox->answer(job->key, reply);
        reach(Step::kAnswered, job->key);
      });
    }

    reach(Step::kDone, CallKey());
  });
}

}  // namespace scx::services
