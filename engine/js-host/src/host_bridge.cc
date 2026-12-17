#include "scx/js_host/host_bridge.h"

#include <array>
#include <cmath>
#include <limits>
#include <tuple>

#include "scx/core/nth.h"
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

/** A node id from the first argument: a whole number that fits 32 bits. */
Result<std::uint32_t> id_argument(std::span<const Value> args) {
  const std::optional<double> number = args.empty() ? std::nullopt : args.front().as_number();

  if (!number || !std::isfinite(*number) || *number < 0 ||
      *number > static_cast<double>(std::numeric_limits<std::uint32_t>::max()) ||
      *number != std::floor(*number)) {
    return std::unexpected(type_error("expected one node id: a whole number from 0 to 2^32 - 1"));
  }

  return static_cast<std::uint32_t>(*number);
}

}  // namespace

HostBridge::HostBridge(Runtime& runtime, tree::Document& document, BridgeHooks hooks)
    : runtime_(&runtime),
      document_(&document),
      hooks_(std::move(hooks)),
      scratch_(kScratchDoubles, 0.0),
      anchor_(std::make_shared<HostBridge*>(this)) {}

HostBridge::~HostBridge() { release(); }

Result<std::unique_ptr<HostBridge>> HostBridge::install(Runtime& runtime, tree::Document& document,
                                                        BridgeHooks hooks) {
  std::unique_ptr<HostBridge> bridge(new HostBridge(runtime, document, std::move(hooks)));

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
      {"requestFrame", bind(&HostBridge::request_frame)},
      {"measure", bind(&HostBridge::measure)},
      {"onDispatch", bind(&HostBridge::on_dispatch)},
  };

  for (const auto& [name, function] : functions) {
    const Object object = runtime_->make_function(std::string(name), function);

    if (auto set = runtime_->set_property(host, name, Value::object(object)); !set) return set;
  }

  return runtime_->set_property(runtime_->global(), kHostGlobal, Value::object(host));
}

void HostBridge::detach_views() {
  for (Object* view : {&ops_view_, &strings_view_, &scratch_view_}) {
    if (*view) std::ignore = runtime_->detach_array_buffer(*view);
    view->reset();
  }

  words_data_ = nullptr;
  strings_data_ = nullptr;
}

void HostBridge::release() {
  *anchor_ = nullptr;
  detach_views();
  dispatch_.reset();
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

  for (const auto* view : {&ops, &strings, &scratch}) {
    if (!*view) return std::unexpected((*view).error());
  }

  words_data_ = buffer.words().data();
  words_size_ = buffer.words().size();
  strings_data_ = buffer.strings().data();
  strings_size_ = buffer.strings().size();
  const Object result = runtime_->make_object();

  const std::pair<std::string_view, Value> fields[] = {
      {"ops", Value::object(*ops)},
      {"strings", Value::object(*strings)},
      {"scratch", Value::object(*scratch)},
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

Result<Value> HostBridge::flush_chunk(std::span<const Value> /*args*/) {
  if (auto checked = check_views(); !checked) {
    const Error& problem = checked.error();

    detach_views();

    return std::unexpected(problem);
  }

  const BusyScope busy(busy_);

  return Value::boolean(document_->flush_chunk(document_->buffer()));
}

Result<Value> HostBridge::request_frame(std::span<const Value> /*args*/) const {
  if (hooks_.request_frame) hooks_.request_frame();

  return Value();
}

Result<Value> HostBridge::measure(std::span<const Value> args) {
  const auto id = id_argument(args);

  if (!id) return std::unexpected(id.error());
  const BusyScope busy(busy_);

  if (hooks_.sync) hooks_.sync();
  const tree::Tree& tree = document_->tree();
  const tree::Tree::Resolved found = tree.resolve(*id);

  if (found.status != tree::Tree::Lookup::kOk) return Value::number(0);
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

  return Value::number(1);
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
