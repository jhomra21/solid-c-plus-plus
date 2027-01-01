#include "scx/js_host/host_bridge.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <tuple>
#include <utility>

#include "scx/core/nth.h"
#include "scx/core/planted.h"
#include "scx/tree/hit_test.h"
#include "scx/tree/schema.h"

namespace scx::js_host {
using js::Error;
using js::ErrorKind;
using js::HostFunction;
using js::Object;
using js::Result;
using js::Runtime;
using js::Value;
using runtime::ConsoleSink;

namespace {

Error type_error(std::string message) {
  return Error{.message = std::move(message), .kind = ErrorKind::kTypeError};
}

std::unexpected<Error> fail(std::string message) {
  return std::unexpected(Error{.message = std::move(message)});
}

/** Marks the bridge busy for the length of a scope. Scopes nest: each restores what it found. */
class BusyScope {
 public:
  explicit BusyScope(bool& flag) : flag_(&flag), was_(flag) { *flag_ = true; }
  BusyScope(const BusyScope&) = delete;
  BusyScope& operator=(const BusyScope&) = delete;
  BusyScope(BusyScope&&) = delete;
  BusyScope& operator=(BusyScope&&) = delete;
  ~BusyScope() { *flag_ = was_; }

 private:
  bool* flag_;
  bool was_;
};

std::span<std::byte> bytes_of(std::span<std::uint32_t> words) {
  // SAFETY: a u32 array may be viewed as bytes; the span covers exactly the same memory.
  return {reinterpret_cast<std::byte*>(words.data()), words.size_bytes()};
}

std::span<std::byte> bytes_of(std::span<std::uint8_t> bytes) {
  // SAFETY: uint8_t and std::byte have the same size and alignment; the span covers the same
  // memory.
  return {reinterpret_cast<std::byte*>(bytes.data()), bytes.size()};
}

std::span<std::byte> bytes_of(std::vector<double>& doubles) {
  // SAFETY: a double array may be viewed as bytes; the span covers exactly the same memory.
  return {reinterpret_cast<std::byte*>(doubles.data()), doubles.size() * sizeof(double)};
}

/** The id of a service call: a whole number that a double holds exactly. */
std::optional<services::CallId> call_id(std::span<const Value> args) {
  constexpr double kLargest = 9007199254740991;
  const std::optional<double> number = args.empty() ? std::nullopt : args.front().as_number();

  if (!number || !(*number >= 1) || *number > kLargest || *number != std::floor(*number)) {
    return std::nullopt;
  }

  return static_cast<services::CallId>(*number);
}

/** True when a number can be a node id: a whole number that fits 32 bits. */
bool is_node_id(double number) {
  return std::isfinite(number) && number >= 0 &&
         number <= static_cast<double>(std::numeric_limits<std::uint32_t>::max()) &&
         number == std::floor(number);
}

}  // namespace

HostBridge::HostBridge(Runtime& runtime, tree::Document& document, tree::EventBuffer& events,
                       BridgeHooks hooks)
    : runtime_(&runtime),
      document_(&document),
      events_(&events),
      hooks_(std::move(hooks)),
      scratch_(kScratchDoubles, 0.0),
      services_(hooks_.services),
      service_session_(services_ != nullptr ? services_->open_session() : 0),
      anchor_(std::make_shared<HostBridge*>(this)) {}

HostBridge::~HostBridge() { release(); }

Result<std::unique_ptr<HostBridge>> HostBridge::install(Runtime& runtime, tree::Document& document,
                                                        tree::EventBuffer& events,
                                                        BridgeHooks hooks) {
  std::unique_ptr<HostBridge> bridge(new HostBridge(runtime, document, events, std::move(hooks)));

  if (auto defined = bridge->define_all(); !defined)
    return std::unexpected(std::move(defined.error()));

  return bridge;
}

Result<HostBridge*> HostBridge::live(const std::weak_ptr<HostBridge*>& anchor) {
  const std::shared_ptr<HostBridge*> strong = anchor.lock();

  if (!strong || *strong == nullptr) return fail("the host bridge was destroyed");
  HostBridge* self = *strong;

  if (self->busy_)
    return fail("the host bridge is busy: a call arrived while the engine was applying a batch");

  return self;
}

HostFunction HostBridge::bind(Method method) {
  return [weak = std::weak_ptr<HostBridge*>(anchor_),
          method](std::span<const Value> args) -> Result<Value> {
    const Result<HostBridge*> self = live(weak);

    if (!self) return std::unexpected(self.error());

    return ((*self)->*method)(args);
  };
}

HostFunction HostBridge::bind(ConstMethod method) {
  return [weak = std::weak_ptr<HostBridge*>(anchor_),
          method](std::span<const Value> args) -> Result<Value> {
    const Result<HostBridge*> self = live(weak);

    if (!self) return std::unexpected(self.error());

    return ((*self)->*method)(args);
  };
}

Result<void> HostBridge::define_all() {
  const Object host = runtime_->make_object();

  const std::pair<std::string_view, HostFunction> functions[] = {
      {"buffers", bind(&HostBridge::buffers)},
      {"flushChunk", bind(&HostBridge::flush_chunk)},
      {"discardChunks", bind(&HostBridge::discard_chunks)},
      {"measure", bind(&HostBridge::measure)},
      {"hitTest", bind(&HostBridge::hit_test)},
      {"requestFrame", bind(&HostBridge::request_frame)},
      {"onDispatch", bind(&HostBridge::on_dispatch)},
      {"serviceCall", bind(&HostBridge::service_call)},
      {"serviceCancel", bind(&HostBridge::service_cancel)},
      {"onAnswers", bind(&HostBridge::on_answers)},
  };

  for (const auto& [name, function] : functions) {
    const Object object = runtime_->make_function(std::string(name), function);

    if (auto set = runtime_->set_property(host, name, Value::object(object)); !set) return set;
  }

  return runtime_->set_property(runtime_->global(), kHostGlobal, Value::object(host));
}

void HostBridge::detach_views() {
  for (Object* view : {&ops_view_, &strings_view_, &scratch_view_, &events_view_}) {
    if (*view) std::ignore = runtime_->detach_array_buffer(*view);
    view->reset();
  }

  words_data_ = nullptr;
  strings_data_ = nullptr;
  events_data_ = nullptr;
}

void HostBridge::release() {
  *anchor_ = nullptr;
  detach_views();
  dispatch_.reset();
  answers_.reset();

  if (services_ != nullptr) std::exchange(services_, nullptr)->close_session(service_session_);
}

Result<Object> HostBridge::view_of(std::span<std::byte> memory, Object& cache) {
  if (cache) return cache;
  auto made = runtime_->make_array_buffer(memory);

  if (!made) return std::unexpected(std::move(made.error()));
  cache = *made;

  return cache;
}

Result<Value> HostBridge::buffers(std::span<const Value> /*args*/) {
  tree::OpBuffer& buffer = document_->buffer();
  const auto ops = view_of(bytes_of(buffer.words()), ops_view_);
  const auto strings = view_of(bytes_of(buffer.strings()), strings_view_);
  const auto scratch = view_of(bytes_of(scratch_), scratch_view_);
  const auto events = view_of(bytes_of(events_->words()), events_view_);

  for (const auto* view : {&ops, &strings, &scratch, &events}) {
    if (!*view) return std::unexpected((*view).error());
  }

  words_data_ = buffer.words().data();
  words_size_ = buffer.words().size();
  strings_data_ = buffer.strings().data();
  strings_size_ = buffer.strings().size();
  events_data_ = events_->words().data();
  const Object result = runtime_->make_object();

  const std::pair<std::string_view, Value> fields[] = {
      {"ops", Value::object(*ops)},
      {"strings", Value::object(*strings)},
      {"scratch", Value::object(*scratch)},
      {"events", Value::object(*events)},
      {"version", Value::number(tree::kProtocolVersion)},
  };

  for (const auto& [name, value] : fields) {
    if (auto set = runtime_->set_property(result, name, value); !set) {
      return std::unexpected(std::move(set.error()));
    }
  }

  return Value::object(result);
}

Result<void> HostBridge::check_views() const {
  if (!ops_view_) return fail("buffers() was never called, so JS holds no view of the op buffer");
  const tree::OpBuffer& buffer = document_->buffer();

  if (buffer.words().data() != words_data_ || buffer.words().size() != words_size_ ||
      buffer.strings().data() != strings_data_ || buffer.strings().size() != strings_size_) {
    return fail("the op buffer was replaced behind JS's back; call buffers() again");
  }

  return {};
}

void HostBridge::apply_committed() {
  if (document_->chunk_error().reason != tree::Reason::kNone &&
      !planted::active(planted::kRefusedChunkRejectsEarly)) {
    return;
  }

  if (hooks_.apply) hooks_.apply();
}

void HostBridge::prepare_read() {
  apply_committed();

  if (hooks_.layout) hooks_.layout();
}

Result<Value> HostBridge::flush_chunk(std::span<const Value> /*args*/) {
  if (auto checked = check_views(); !checked) {
    const Error& problem = checked.error();

    detach_views();

    return std::unexpected(problem);
  }

  const BusyScope busy(busy_);

  apply_committed();

  return Value::boolean(document_->flush_chunk(document_->buffer()));
}

Result<Value> HostBridge::discard_chunks(std::span<const Value> /*args*/) {
  const BusyScope busy(busy_);

  apply_committed();
  document_->discard_chunks();

  return Value();
}

Result<Value> HostBridge::request_frame(std::span<const Value> /*args*/) const {
  if (hooks_.request_frame) hooks_.request_frame();

  return Value();
}

double HostBridge::measure_node(std::uint32_t id) {
  const BusyScope busy(busy_);

  prepare_read();
  const tree::Tree& tree = document_->tree();
  const tree::Tree::Resolved found = tree.resolve(id);

  if (found.status != tree::Tree::Lookup::kOk) return 0;
  double x = 0;
  double y = 0;
  const tree::Node* node = tree.node(found.index);

  while (node != nullptr) {
    x += node->rect.x;
    y += node->rect.y;
    node = node->parent == 0 ? nullptr : tree.node(node->parent);
  }

  const tree::Node& target = *tree.node(found.index);

  const std::array<double, 4> rect{x, y, target.rect.width, target.rect.height};

  for (std::size_t index = 0; index < rect.size(); ++index) nth(scratch_, index) = nth(rect, index);

  return 1;
}

double HostBridge::hit_at(double x, double y) {
  const BusyScope busy(busy_);

  prepare_read();

  const auto hit = tree::hit_test(document_->tree(), document_->live_slots(), static_cast<float>(x),
                                  static_cast<float>(y));

  return hit ? static_cast<double>(hit->id) : 0.0;
}

Result<Value> HostBridge::measure(std::span<const Value> args) {
  const std::optional<double> id = args.empty() ? std::nullopt : args.front().as_number();

  if (!id) return std::unexpected(type_error("expected one node id: a number"));

  // A number that is no id names no live node: 0.
  return Value::number(is_node_id(*id) ? measure_node(static_cast<std::uint32_t>(*id)) : 0);
}

Result<Value> HostBridge::hit_test(std::span<const Value> args) {
  constexpr std::size_t kPointArguments = 2;

  if (args.size() < kPointArguments) {
    return std::unexpected(type_error("expected a point: two numbers, x and y"));
  }

  const std::optional<double> x = args.front().as_number();
  const std::optional<double> y = args.subspan(1).front().as_number();

  if (!x || !y) return std::unexpected(type_error("expected a point: two numbers, x and y"));

  return Value::number(hit_at(*x, *y));
}

std::uint32_t HostBridge::take_events_dropped() {
  double& slot = nth(scratch_, kScratchEventsDropped);
  const double was = slot;

  slot = 0;

  return was >= 0 && was < 4294967295.0 ? static_cast<std::uint32_t>(was) : 0;
}

void HostBridge::mark_broken() {
  broken_ = true;
  nth(scratch_, kScratchBroken) = 1;
}

std::vector<services::Item> HostBridge::take_answers() {
  std::vector<services::Item> items = services_->take();

  if (planted::active(planted::kServiceAnswerCrossesReload)) return items;

  // A script that is gone has closed its session, so this finds something only if that is wrong.
  std::erase_if(
      items, [this](const services::Item& item) { return item.key.session != service_session_; });

  return items;
}

Result<Value> HostBridge::service_call(std::span<const Value> args) {
  constexpr std::size_t kCallArguments = 4;
  const std::optional<services::CallId> id = call_id(args);

  const bool texts =
      args.size() == kCallArguments && std::ranges::all_of(args.subspan(1), [](const Value& value) {
        return value.as_string() != nullptr;
      });

  if (!id || !texts) {
    return std::unexpected(type_error("expected a call id, a service, a method and JSON text"));
  }

  if (*id <= last_call_ && !planted::active(planted::kServiceIdReused)) {
    return std::unexpected(type_error("a call id must be larger than the one before it"));
  }

  last_call_ = *id;
  services::Refusal refused = services::Refusal::kUnknownService;

  if (broken_) {
    refused = services::Refusal::kBroken;
  } else if (services_ != nullptr) {
    refused = services_->call({
        .key = {.session = service_session_, .id = *id},
        .service = *nth(args, 1).as_string(),
        .method = *nth(args, 2).as_string(),
        .arguments = *nth(args, 3).as_string(),
    });
  }

  return Value::number(static_cast<double>(refused));
}

Result<Value> HostBridge::service_cancel(std::span<const Value> args) {
  const std::optional<services::CallId> id = call_id(args);

  if (!id) return std::unexpected(type_error("expected the id of a call"));

  if (services_ != nullptr) services_->cancel({.session = service_session_, .id = *id});

  return Value();
}

Result<Value> HostBridge::on_answers(std::span<const Value> args) {
  const Object callback = args.empty() ? nullptr : args.front().as_object();

  if (!callback) return std::unexpected(type_error("onAnswers expects a function"));
  answers_ = callback;

  return Value();
}

Result<Value> HostBridge::on_dispatch(std::span<const Value> args) {
  const Object callback = args.empty() ? nullptr : args.front().as_object();

  if (!callback) return std::unexpected(type_error("onDispatch expects a function"));
  dispatch_ = callback;

  return Value();
}

tree::ApplyResult HostBridge::apply() {
  const BusyScope busy(busy_);

  return document_->apply();
}

Result<void> HostBridge::replace_buffers(std::span<const std::uint32_t> words,
                                         std::span<const std::uint8_t> strings) {
  if (busy_)
    return fail("the host bridge is busy: the buffers cannot be replaced while a batch is applied");
  detach_views();
  document_->buffer().assign(words, strings);

  return {};
}

}  // namespace scx::js_host
