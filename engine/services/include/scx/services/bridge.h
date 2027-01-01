#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <thread>
#include <vector>

#include "scx/services/outbox.h"
#include "scx/services/provider.h"
#include "scx/services/service.h"

namespace scx::services {

struct Job;

/** What a run did with services, for the report at its end. */
struct BridgeStats {
  /** The service thread was started. */
  bool thread = false;
  std::uint64_t calls = 0;
  /** Answers that came after their call was cancelled or out of time. */
  std::uint64_t late = 0;
};

/**
 * The services of a windowed app. The object belongs to the frame thread; what the service thread
 * shares with it are two queues, each with one mutex and each owned by both: the calls
 * (CallQueue) and the answers (Outbox).
 *
 * The thread starts with the first call that needs it, and an app that calls none has none. Calls
 * to one service run one at a time in order, and their answers arrive in that order.
 *
 * The app must be closed in this order: shutdown(), then the window, then this object.
 */
class Bridge final : public Provider {
 public:
  explicit Bridge(Registry registry);
  Bridge(const Bridge&) = delete;
  Bridge& operator=(const Bridge&) = delete;
  Bridge(Bridge&&) = delete;
  Bridge& operator=(Bridge&&) = delete;
  /** Ends the process when a call still hangs: its thread must not go on without an owner. */
  ~Bridge() override;

  void close_session(SessionId session) override;
  Refusal call(const Request& request) override;
  void cancel(CallKey key) override;
  bool ready() const override;
  std::vector<Item> take() override;
  std::optional<Clock::time_point> next_due() const override;

  /** What wakes the window's loop: see Outbox::set_waker(). */
  void set_waker(std::function<void()> waker) { outbox_->set_waker(std::move(waker)); }

  /**
   * Takes no new calls, lets the ones that wait run for at most a second, and makes the waker
   * safe to lose: after it returns no other thread touches the window. Twice is fine.
   */
  void shutdown();

  /**
   * After shutdown(): returns `code`, or, when a call never returned, flushes the output and ends
   * the process with it. Call it last, when everything else of the app is gone.
   */
  int finish(int code) const;

  BridgeStats stats() const;

 private:
  /** A call that JS waits for. */
  struct Live {
    /** None on the frame lane, which cannot hang without the frame thread hanging too. */
    std::optional<Clock::time_point> due;
  };

  bool start_thread();
  Refusal queue(const Request& request, std::shared_ptr<const MethodEntry> method);
  void run_frame_jobs();
  void expire(Clock::time_point now);

  Registry registry_;
  std::shared_ptr<CallQueue> calls_;
  std::shared_ptr<Outbox> outbox_;
  std::vector<Job> frame_jobs_;
  std::map<CallKey, Live> live_;
  std::thread thread_;
  bool thread_started_ = false;
  std::uint64_t call_count_ = 0;
  bool closing_ = false;
  bool stuck_ = false;
};

}  // namespace scx::services
