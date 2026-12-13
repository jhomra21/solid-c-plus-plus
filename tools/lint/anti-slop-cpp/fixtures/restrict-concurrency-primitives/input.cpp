#include <atomic>
#include <mutex>
#include <thread>

// std::thread in a comment and "std::mutex" in a string are not uses.
const char* text = "std::atomic<int>";

struct State {
  std::mutex lock;
  std::atomic<int> count{0};
  std::atomic_flag flag;
  std::shared_mutex shared_lock;
  std::condition_variable wake;
  std::jthread worker;
};

void run() {
  std::thread worker([] {});
  const std::scoped_lock guard(lock);
  std::this_thread::yield();
  auto result = std::async([] { return 1; });
  std::atomic_thread_fence(std::memory_order_seq_cst);
  std::thread_local_storage_is_not_a_name x;
}
