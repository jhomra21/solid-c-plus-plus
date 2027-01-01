#include "scx/services/waiting_items.h"

#include <utility>

namespace scx::services {

void WaitingItems::add(Item item) {
  if (bytes_ + item.text.size() > kMaxWaitingBytes) {
    item.ok = false;
    item.text = failure_text({
        .code = "answers_full",
        .message = "more than 16 MiB of answers wait for the app",
    });
  }

  bytes_ += item.text.size();
  items_.push_back(std::move(item));
}

void WaitingItems::remove_if(const std::function<bool(const CallKey& key)>& unwanted) {
  std::erase_if(items_, [this, &unwanted](const Item& item) {
    if (!unwanted(item.key)) return false;
    bytes_ -= item.text.size();

    return true;
  });
}

std::vector<Item> WaitingItems::take() {
  bytes_ = 0;

  return std::exchange(items_, {});
}

void WaitingItems::clear() {
  items_.clear();
  bytes_ = 0;
}

}  // namespace scx::services
