#include "scx/services/outbox.h"

#include <algorithm>
#include <utility>

#include "scx/core/planted.h"

namespace scx::services {

namespace {

Failure print_failure(json::PrintProblem problem) {
  switch (problem) {
    case json::PrintProblem::kTooLong:
      return {.code = "answer_too_large", .message = "the answer is larger than 1 MiB"};
    case json::PrintProblem::kBadText:
      return {.code = "bad_answer", .message = "the answer has a text that is not UTF-8"};
    case json::PrintProblem::kBadNumber:
      return {.code = "bad_answer", .message = "the answer has a number that JSON cannot hold"};
    case json::PrintProblem::kTooDeep:
      break;
  }

  return {.code = "bad_answer", .message = "the answer is nested too deeply"};
}

Item failed(CallKey key, const Failure& failure) {
  return {.key = key, .ok = false, .text = failure_text(failure)};
}

Item make_item(CallKey key, const Reply& reply) {
  if (!reply) return failed(key, reply.error());
  auto text = json::print(*reply, kMaxTextBytes);

  if (!text) return failed(key, print_failure(text.error()));

  return {.key = key, .ok = true, .text = std::move(*text)};
}

}  // namespace

std::string failure_text(const Failure& failure) {
  json::Object members;

  members.push_back({.key = "code", .value = Value{failure.code}});
  members.push_back({.key = "message", .value = Value{failure.message}});
  const Value value{std::move(members)};

  // A message may hold what an exception said, in any encoding or length.
  return json::print(value, kMaxTextBytes)
      .value_or(R"({"code":"internal","message":"the failure's own text cannot be shown"})");
}

void Outbox::expect(CallKey key) {
  const std::scoped_lock lock(mutex_);

  open_.insert(key);
}

void Outbox::answer(CallKey key, const Reply& reply) { put(key, reply, true); }

bool Outbox::answer_here(CallKey key, const Reply& reply) { return put(key, reply, false); }

bool Outbox::put(CallKey key, const Reply& reply, bool wake) {
  // Printed before the lock is taken: the frame thread never waits for a large answer.
  Item item = make_item(key, reply);
  const std::scoped_lock lock(mutex_);

  if (closed_ || open_.erase(key) == 0) {
    ++dropped_;

    return false;
  }

  if (waiting_bytes_ + item.text.size() > kMaxWaitingBytes) {
    item = failed(
        key, {.code = "answers_full", .message = "more than 16 MiB of answers wait for the app"});
  }

  waiting_bytes_ += item.text.size();
  waiting_.push_back(std::move(item));

  if (wake && waker_) waker_();

  return true;
}

void Outbox::forget(CallKey key) {
  const std::scoped_lock lock(mutex_);

  open_.erase(key);
  std::erase_if(waiting_, [this, key](const Item& item) {
    if (item.key != key) return false;
    waiting_bytes_ -= item.text.size();

    return true;
  });
}

void Outbox::forget_session(SessionId session) {
  const std::scoped_lock lock(mutex_);

  std::erase_if(open_, [session](const CallKey& key) { return key.session == session; });
  std::erase_if(waiting_, [this, session](const Item& item) {
    if (item.key.session != session) return false;
    waiting_bytes_ -= item.text.size();

    return true;
  });
}

std::vector<Item> Outbox::take() {
  std::vector<Item> taken;

  {
    const std::scoped_lock lock(mutex_);

    taken.swap(waiting_);
    waiting_bytes_ = 0;
  }

  if (planted::active(planted::kServiceSwapsIds) && taken.size() > 1) {
    std::swap(taken.front().key, taken.back().key);
  }

  return taken;
}

bool Outbox::empty() const {
  const std::scoped_lock lock(mutex_);

  return waiting_.empty();
}

void Outbox::set_waker(std::function<void()> waker) {
  const std::scoped_lock lock(mutex_);

  if (!closed_) waker_ = std::move(waker);
}

void Outbox::close() {
  const std::scoped_lock lock(mutex_);

  closed_ = true;
  waker_ = nullptr;
  open_.clear();
  waiting_.clear();
  waiting_bytes_ = 0;
}

std::uint64_t Outbox::dropped() const {
  const std::scoped_lock lock(mutex_);

  return dropped_;
}

}  // namespace scx::services
