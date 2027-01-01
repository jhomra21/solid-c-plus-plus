#import <Foundation/Foundation.h>
#include <dispatch/dispatch.h>
#include <pthread.h>
#include <unistd.h>

#include <new>
#include <utility>

#include "worker_host.h"

namespace scx::services {

// The semaphore counts every set(), so several before one wait() only make the next waits return
// at once, which wait() may do for nothing anyway.
WakeEvent::WakeEvent() {
  const dispatch_semaphore_t semaphore = dispatch_semaphore_create(0);

  if (semaphore == nil) throw std::bad_alloc();
  handle_ = (__bridge_retained void*)semaphore;
}

// The transfer gives the reference back to ARC, which releases it at the end of the statement.
WakeEvent::~WakeEvent() { (void)(__bridge_transfer dispatch_semaphore_t)handle_; }

void WakeEvent::set() { dispatch_semaphore_signal((__bridge dispatch_semaphore_t)handle_); }

void WakeEvent::wait() {
  dispatch_semaphore_wait((__bridge dispatch_semaphore_t)handle_, DISPATCH_TIME_FOREVER);
}

WorkerThread::WorkerThread(std::function<void()> body) {
  std::promise<void> ended;

  ended_ = ended.get_future();
  thread_ = std::thread([body = std::move(body), ended = std::move(ended)]() mutable {
    // Ready after the destructors of the thread_local objects, whatever `body` leaves there.
    ended.set_value_at_thread_exit();
    body();
  });
}

bool WorkerThread::join_within(std::chrono::milliseconds limit) {
  if (ended_.wait_for(limit) != std::future_status::ready) return false;
  // What is left is the end of the thread in the system's own library.
  thread_.join();

  return true;
}

void with_thread_setup(const std::function<void()>& body) {
  pthread_setname_np("scx-services");
  body();
}

void with_call_setup(const std::function<void()>& body) {
  // A thread of ours has no pool, and without one what a call autoreleases is never freed.
  @autoreleasepool {
    body();
  }
}

void end_process(int code) { _exit(code); }

}  // namespace scx::services
