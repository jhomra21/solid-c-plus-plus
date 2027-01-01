#pragma once

#include <cstddef>
#include <functional>
#include <vector>

#include "scx/services/provider.h"

namespace scx::services {

/** Answers that JS has not taken, in order. They hold kMaxWaitingBytes of JSON and no more. */
class WaitingItems {
 public:
  /** Over the limit the call gets the failure `answers_full` in place of its answer. */
  void add(Item item);
  void remove_if(const std::function<bool(const CallKey& key)>& unwanted);
  std::vector<Item> take();
  void clear();

  bool empty() const { return items_.empty(); }
  std::size_t size() const { return items_.size(); }

 private:
  std::vector<Item> items_;
  std::size_t bytes_ = 0;
};

}  // namespace scx::services
