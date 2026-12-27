#include "scx/wasm/web_engine_wasm.h"

#include <algorithm>
#include <string_view>

#include "scx/core/nth.h"
#include "scx/platform/window.h"
#include "scx/tree/dump.h"
#include "scx/tree/hit_test.h"

namespace scx::wasm {

namespace {

std::size_t index_of(Stat which) { return static_cast<std::size_t>(which); }

/** The first element (not text node) whose key prop is `key`. */
const tree::Node* find_key(const tree::Tree& tree, const std::string& key) {
  for (std::uint32_t index = 0; index < tree.slot_count(); ++index) {
    const tree::Node* node = tree.node(index);

    if (node == nullptr || node->is_text_node) continue;
    const std::string* own = node->props.str(tree::PropId::kKey);

    if (own != nullptr && *own == key) return node;
  }

  return nullptr;
}

}  // namespace

WebEngine::WebEngine(const EngineConfig& config, text::FontEngine font)
    : config_(config), document_(config.op_words, config.string_bytes), font_(std::move(font)) {}

std::expected<std::unique_ptr<WebEngine>, std::string> WebEngine::create(
    const EngineConfig& config, std::vector<text::FontData> fonts) {
  auto font = text::FontEngine::load_family_from_memory(std::move(fonts), config.atlas_side);

  if (!font) return std::unexpected(font.error());
  std::unique_ptr<WebEngine> engine(new WebEngine(config, std::move(*font)));

  if (!config.gpu) return engine;
  const platform::NativeHandle canvas{.kind = platform::NativeHandle::Kind::kWebCanvas};
  auto renderer = gpu::Renderer::create(canvas, config.pixels);

  if (!renderer) return std::unexpected(renderer.error());
  engine->renderer_ = std::move(*renderer);
  engine->frames_ =
      std::make_unique<FrameRenderer>(&engine->document_, &engine->font_, engine->renderer_.get());

  return engine;
}

void WebEngine::set_viewport(float width, float height, float scale) {
  width_ = width;
  height_ = height;
  scale_ = scale;

  if (renderer_) renderer_->resize(device_size(width, height, scale));
}

tree::ApplyResult WebEngine::apply() { return document_.apply(); }

void WebEngine::apply_for_read() {
  // A refused chunk is of the batch being written, and the ones before it were applied before it
  // was flushed: applying now would reject the batch the writer is about to drop.
  if (document_.chunk_error().reason == tree::Reason::kNone) apply();
}

void WebEngine::layout() { document_.update_layout(font_, width_, height_); }

bool WebEngine::measure(std::uint32_t id, std::array<double, 4>& rect) {
  apply_for_read();
  layout();
  const tree::Tree& tree = document_.tree();
  const tree::Tree::Resolved found = tree.resolve(id);

  if (found.status != tree::Tree::Lookup::kOk) return false;
  double x = 0;
  double y = 0;
  const tree::Node* node = tree.node(found.index);

  while (node != nullptr) {
    x += node->rect.x;
    y += node->rect.y;
    node = node->parent == 0 ? nullptr : tree.node(node->parent);
  }

  const tree::Node& target = *tree.node(found.index);

  rect = {x, y, target.rect.width, target.rect.height};

  return true;
}

std::uint32_t WebEngine::hit_test(float x, float y) {
  apply_for_read();
  layout();
  const auto hit = tree::hit_test(document_.tree(), document_.live_slots(), x, y);

  return hit ? hit->id : 0;
}

std::uint32_t WebEngine::pointer(tree::PointerInput::Kind kind, float x, float y,
                                 std::uint32_t time_ms) {
  apply();
  layout();

  return router_
      .route(document_.tree(), document_.live_slots(),
             {.kind = kind, .x = x, .y = y, .time_ms = time_ms}, events_)
      .records;
}

bool WebEngine::key_rect(const std::string& key, std::array<double, 4>& rect) const {
  const tree::Node* node = find_key(document_.tree(), key);

  if (node == nullptr) return false;
  rect = {node->rect.x, node->rect.y, node->rect.width, node->rect.height};

  return true;
}

std::expected<void, std::string> WebEngine::frame() {
  if (!frames_) return std::unexpected("this engine was created without a GPU");
  const auto apply_before = document_.apply_time();

  auto drawn = frames_->draw({
      .width = width_,
      .height = height_,
      .scale = scale_,
      .clear = config_.clear,
      .capture = capture_next_,
  });

  capture_next_ = false;

  if (!drawn) return std::unexpected(drawn.error());
  const FrameTimes& times = frames_->last_times();
  const gpu::RenderTiming& timing = renderer_->last_timing();
  const tree::PaintStats& painted = frames_->last_paint();

  nth(stats_, index_of(Stat::kLayout)) = static_cast<double>(times.layout_ns);
  nth(stats_, index_of(Stat::kPaint)) = static_cast<double>(times.paint_ns);
  nth(stats_, index_of(Stat::kRender)) = static_cast<double>(times.render_ns);
  nth(stats_, index_of(Stat::kAcquire)) = static_cast<double>(timing.acquire_ns);
  nth(stats_, index_of(Stat::kRecord)) = static_cast<double>(timing.record_ns);
  nth(stats_, index_of(Stat::kSubmit)) = static_cast<double>(timing.submit_ns);
  nth(stats_, index_of(Stat::kApply)) =
      static_cast<double>((document_.apply_time() - apply_before).count());
  nth(stats_, index_of(Stat::kVisited)) = painted.visited;
  nth(stats_, index_of(Stat::kCulled)) = painted.culled;
  nth(stats_, index_of(Stat::kEmitted)) = painted.emitted;
  nth(stats_, index_of(Stat::kGlyphs)) = painted.glyphs;

  return {};
}

void WebEngine::request_capture() {
  captured_.reset();
  capture_next_ = true;

  if (renderer_) renderer_->defer_capture(true);
}

const gpu::Image* WebEngine::capture() {
  if (!renderer_) return nullptr;
  auto taken = renderer_->take_capture();

  if (taken && *taken) captured_ = std::move(**taken);

  return captured_ ? &*captured_ : nullptr;
}

std::string WebEngine::dump() {
  layout();

  return tree::dump_json(document_.tree());
}

double WebEngine::stat(Stat which) const { return nth(stats_, index_of(which)); }

const gpu::AdapterInfo* WebEngine::adapter() const {
  return renderer_ ? &renderer_->adapter() : nullptr;
}

std::string WebEngine::gpu_error() const {
  return renderer_ ? renderer_->first_error() : std::string();
}

}  // namespace scx::wasm
