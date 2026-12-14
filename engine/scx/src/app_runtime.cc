#include "app_runtime.h"

#include <format>

#include "scx/tree/dump.h"
#include "scx/tree/reason.h"
#include "scx/tree/schema_info.h"

namespace scx::detail {

namespace {

std::string batch_ops(const tree::ApplyStats& stats) {
  std::string out;

  for (const tree::OpInfo& info : tree::kOpInfos) {
    const std::uint32_t count = stats.by_opcode.at(static_cast<std::size_t>(info.opcode));

    if (count == 0) continue;
    out += std::format("{}{}:{}", out.empty() ? "" : ",", tree::json_string(info.name), count);
  }

  return out;
}

}  // namespace

Runtime::Runtime(tree::Document* document, AppInstance* app, const Clock* clock,
                 VirtualClock* virtual_clock, TraceWriter* trace)
    : document_(document),
      app_(app),
      clock_(clock),
      virtual_clock_(virtual_clock),
      trace_(trace),
      reconciler_(document) {
  app_->core.clock = clock;
}

void Runtime::set_viewport(text::FontEngine* font, float width, float height) {
  font_ = font;
  width_ = width;
  height_ = height;
}

void Runtime::trace(std::string_view json) const {
  if (trace_ != nullptr) trace_->line(json);
}

std::string Runtime::key_of(std::uint32_t index) const {
  const tree::Node* node = document_->tree().node(index);
  const std::string* key = node != nullptr ? node->props.str(tree::PropId::kKey) : nullptr;

  return key != nullptr ? tree::json_string(*key) : "null";
}

void Runtime::trace_input(const tree::PointerInput& input, const tree::Routed& routed) const {
  if (trace_ == nullptr) return;
  const char* kind = "pointer_cancel";

  if (input.kind == tree::PointerInput::Kind::kDown) kind = "pointer_down";

  if (input.kind == tree::PointerInput::Kind::kUp) kind = "pointer_up";

  const std::string hit =
      routed.hit ? std::format(R"({{"id":{},"key":{}}})", routed.hit->id, key_of(routed.hit->index))
                 : "null";

  trace(std::format(R"({{"type":"input","t":{},"kind":"{}","x":{},"y":{},"hit":{},"records":{}}})",
                    input.time_ms, kind, input.x, input.y, hit, routed.records));
}

void Runtime::trace_batch(const tree::UpdateResult& update) const {
  if (trace_ == nullptr) return;

  if (!update.batch) {
    trace(std::format(R"({{"type":"batch","t":{},"status":"invalid","error":{}}})", now_ms(),
                      tree::json_string(update.error)));

    return;
  }

  const tree::ApplyResult& batch = *update.batch;

  trace(std::format(
      R"({{"type":"batch","t":{},"status":"{}","frame_seq":{},"total":{},"ops":{{{}}},"reason":"{}"}})",
      now_ms(), update.applied ? "applied" : "refused", batch.frame_seq, batch.stats.ops,
      batch_ops(batch.stats), tree::reason_name(batch.reason)));
}

Outcome Runtime::rebuild() {
  ++views_;
  const tree::Element root = app_->render();

  trace(std::format(R"({{"type":"view","n":{},"t":{}}})", views_, now_ms()));

  if (!app_->core.error.empty()) return std::unexpected(std::exchange(app_->core.error, {}));
  const tree::UpdateResult update = reconciler_.update(root);

  trace_batch(update);

  if (!update.applied) return std::unexpected(update.error);

  return {};
}

Outcome Runtime::mount() {
  if (auto built = rebuild(); !built) return built;
  app_->start();

  if (!app_->core.error.empty()) return std::unexpected(std::exchange(app_->core.error, {}));

  return settle();
}

Outcome Runtime::dispatch() {
  auto drained = events_.drain();

  if (!drained) return std::unexpected(drained.error());

  if (drained->dropped != 0) {
    trace(std::format(R"({{"type":"events","t":{},"dropped":{}}})", now_ms(), drained->dropped));
  }

  for (const tree::EventRecord& record : drained->records) {
    const tree::PressHandler* handler =
        record.kind == tree::kEventPress ? reconciler_.press_handler(record.id) : nullptr;

    const tree::Tree::Resolved found = document_->tree().resolve(record.id);
    const std::string key = found.status == tree::Tree::Lookup::kOk ? key_of(found.index) : "null";

    trace(std::format(
        R"({{"type":"event","t":{},"kind":"{}","id":{},"key":{},"x":{},"y":{},"handled":{}}})",
        record.time_ms, tree::event_kind_name(record.kind), record.id, key, record.x, record.y,
        handler != nullptr ? "true" : "false"));

    if (handler != nullptr) (*handler)();
  }

  if (!app_->core.error.empty()) return std::unexpected(std::exchange(app_->core.error, {}));

  return {};
}

Outcome Runtime::settle() {
  if (auto handled = dispatch(); !handled) return handled;

  if (!app_->core.dirty) return {};

  return rebuild();
}

Outcome Runtime::input(std::span<const tree::PointerInput> inputs) {
  if (font_ != nullptr) document_->update_layout(*font_, width_, height_);

  for (const tree::PointerInput& in : inputs) {
    const tree::Routed routed =
        router_.route(document_->tree(), document_->live_slots(), in, events_);

    trace_input(in, routed);
  }

  return settle();
}

Outcome Runtime::fire_next_timer(Millis limit, bool& fired) {
  fired = false;
  const auto due = app_->core.next_due();

  if (!due || *due > limit) return {};

  if (virtual_clock_ != nullptr) virtual_clock_->advance_to(*due);
  const std::function<void()> run = app_->core.take_due(*due);

  if (!run) return {};
  fired = true;
  run();

  if (!app_->core.error.empty()) return std::unexpected(std::exchange(app_->core.error, {}));

  return settle();
}

Outcome Runtime::advance_to(Millis target) {
  for (int runs = 0;; ++runs) {
    if (runs >= kMaxTimerRuns) {
      return std::unexpected(
          std::format("{} timers ran and more are due: the timers do not settle", kMaxTimerRuns));
    }

    bool fired = false;

    if (auto step = fire_next_timer(target, fired); !step) return step;

    if (!fired) break;
  }

  if (virtual_clock_ != nullptr) virtual_clock_->advance_to(target);

  return {};
}

Outcome Runtime::run_until_idle() {
  for (int runs = 0; runs < kMaxTimerRuns; ++runs) {
    bool fired = false;

    if (auto step = fire_next_timer(clock_->now(), fired); !step) return step;

    if (!fired) return {};
  }

  return std::unexpected(
      std::format("not idle after {} timer runs: a timer keeps setting another that is already due",
                  kMaxTimerRuns));
}

}  // namespace scx::detail
