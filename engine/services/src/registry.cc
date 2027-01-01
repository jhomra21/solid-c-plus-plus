#include <algorithm>
#include <format>
#include <stdexcept>
#include <utility>

#include "call_queue.h"
#include "scx/services/service.h"

namespace scx::services {

CancelToken::CancelToken(std::shared_ptr<CallQueue> queue, CallKey key)
    : queue_(std::move(queue)), key_(key) {}

bool CancelToken::cancelled() const { return queue_ != nullptr && queue_->cancelled(key_); }

bool CancelToken::wait_for(std::chrono::milliseconds limit) const {
  return queue_ != nullptr && queue_->wait_cancelled(key_, limit);
}

namespace {

/** The entry of that name in a list of named things, or its end. */
auto named(auto& list, std::string_view name) {
  return std::ranges::find_if(list, [name](const auto& entry) { return entry.name == name; });
}

}  // namespace

void Registry::add_service(std::string_view service, Lane lane) {
  if (has_service(service)) {
    throw std::logic_error(std::format("the service {} was added twice", service));
  }

  services_.push_back({.name = std::string(service), .lane = lane});
}

void Registry::add(std::string_view service, std::string_view method, Method run,
                   std::chrono::seconds deadline) {
  const auto owner = named(services_, service);

  if (owner == services_.end()) {
    throw std::logic_error(std::format("{}.{}: add the service first", service, method));
  }

  if (named(owner->methods, method) != owner->methods.end()) {
    throw std::logic_error(std::format("the method {}.{} was added twice", service, method));
  }

  owner->methods.push_back({
      .name = std::string(method),
      .entry = std::make_shared<const MethodEntry>(
          MethodEntry{.lane = owner->lane, .run = std::move(run), .deadline = deadline}),
  });
}

bool Registry::has_service(std::string_view service) const {
  return named(services_, service) != services_.end();
}

std::shared_ptr<const MethodEntry> Registry::find(std::string_view service,
                                                  std::string_view method) const {
  const auto owner = named(services_, service);

  if (owner == services_.end()) return nullptr;
  const auto found = named(owner->methods, method);

  return found == owner->methods.end() ? nullptr : found->entry;
}

}  // namespace scx::services
