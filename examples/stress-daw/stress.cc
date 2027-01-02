#include "stress.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <string_view>

#include "scx/core/alloc_counter.h"
#include "scx/core/color.h"
#include "scx/core/nth.h"
#include "scx/core/startup_trace.h"
#include "scx/tree/live_slots.h"

namespace scx::stress_daw {

namespace {

constexpr std::size_t kOpWords = 262144;
constexpr std::size_t kStringBytes = 1048576;
constexpr Color kBackground = unpack_rgba8(0x0b0c0eff);
constexpr std::string_view kKeyPlayhead = "playhead";

std::int64_t now_ns() {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

std::expected<text::FontEngine, std::string> load_font(const Options& options) {
  const std::array<text::FontFile, 2> files{
      {
          {.path = options.font_dir / "Inter-Regular.ttf", .weight = 400},
          {.path = options.font_dir / "Inter-SemiBold.ttf", .weight = 600},
      },
  };

  auto font = text::FontEngine::load_family(files, options.atlas_side);

  if (font && options.text_cache_bytes != 0) font->set_cache_budget(options.text_cache_bytes);

  return font;
}

/** The rect of the node with this key, or nullopt. */
std::optional<Rect> rect_of(const tree::Tree& tree, std::string_view key) {
  for (std::uint32_t index = 0; index < tree.slot_count(); ++index) {
    const tree::Node* node = tree.node(index);

    if (node == nullptr || node->is_text_node) continue;
    const std::string* own = node->props.str(tree::PropId::kKey);

    if (own != nullptr && *own == key) return node->rect;
  }

  return std::nullopt;
}

std::expected<Extents, std::string> read_extents(const tree::Tree& tree) {
  const auto pane = rect_of(tree, "arrangement");
  const auto content = rect_of(tree, "arrangement-content");
  const auto playhead = rect_of(tree, kKeyPlayhead);
  const auto list = rect_of(tree, "list");
  const auto list_content = rect_of(tree, "list-content");

  if (!pane || !content || !playhead || !list || !list_content) {
    return std::unexpected(
        "the scene lacks one of arrangement, arrangement-content, playhead, list, list-content");
  }

  return Extents{
      .playhead = std::max(0.0, static_cast<double>(pane->width - playhead->width)),
      .scroll_x = std::max(0.0, static_cast<double>(content->width - pane->width)),
      .scroll_y = std::max(0.0, static_cast<double>(list_content->height - list->height)),
  };
}

}  // namespace

std::expected<SceneParts, std::string> Stress::load_scene(const Options& options) {
  auto font = load_font(options);

  if (!font) return std::unexpected(font.error());

  auto app = JsApp::create({
      .bundle = options.bundle,
      .op_words = kOpWords,
      .string_bytes = kStringBytes,
      .launch =
          {
              {"live", js::Value::number(options.live ? 1 : 0)},
              {"labels", js::Value::number(options.labels ? 1 : 0)},
              {"seed", js::Value::number(options.seed)},
              {"stallMs", js::Value::number(options.stall_ms)},
          },
      .name = "scx-stress-daw",
  });

  if (!app) return std::unexpected(app.error());
  std::string error;

  if (!(*app)->load(error)) return std::unexpected(error);

  if ((*app)->error_count() != 0)
    return std::unexpected("the bundle reported errors while it loaded");

  return SceneParts{.font = std::move(*font), .app = std::move(*app)};
}

std::unique_ptr<Stress> Stress::create(const Options& options,
                                       std::unique_ptr<gpu::Renderer> renderer, SceneParts parts) {
  return std::unique_ptr<Stress>(
      new Stress(options, std::move(renderer), std::move(parts.font), std::move(parts.app)));
}

Stress::Stress(const Options& options, std::unique_ptr<gpu::Renderer> renderer,
               text::FontEngine font, std::unique_ptr<JsApp> app)
    : options_(options),
      renderer_(std::move(renderer)),
      font_(std::move(font)),
      app_(std::move(app)),
      frames_renderer_(&app_->document(), &font_, renderer_.get()),
      model_(options.seed) {}

Stress::~Stress() = default;

std::expected<void, std::string> Stress::prepare(const FrameGeometry& geometry) {
  geometry_ = geometry;
  app_->set_layout_sync(
      [this] { app_->document().update_layout(font_, geometry_.width, geometry_.height); });
  app_->document().update_layout(font_, geometry.width, geometry.height);
  startup::mark("layout_prepared");

  const auto extents = read_extents(app_->document().tree());

  if (!extents) return std::unexpected(extents.error());
  transport_ = std::make_unique<Transport>(*extents, options_.speed);

  return {};
}

void Stress::write_transport() {
  tree::LiveSlots& slots = app_->document().live_slots();
  const TransportValues values = transport_->at(frames_);

  slots.set(kPlayheadSlot, values.playhead);
  slots.set(kScrollXSlot, values.scroll_x);
  slots.set(kScrollYSlot, values.scroll_y);
  observed_.playhead = std::max(observed_.playhead, static_cast<double>(values.playhead));
  observed_.scroll_x = std::max(observed_.scroll_x, static_cast<double>(values.scroll_x));
  observed_.scroll_y = std::max(observed_.scroll_y, static_cast<double>(values.scroll_y));

  const std::array<double, 4> lows{
      observed_.lowest,
      static_cast<double>(values.playhead),
      static_cast<double>(values.scroll_x),
      static_cast<double>(values.scroll_y),
  };

  observed_.lowest = *std::ranges::min_element(lows);
}

void Stress::tick() {
  write_transport();

  if (options_.live) {
    tree::LiveSlots& slots = app_->document().live_slots();
    const auto& levels = model_.step();

    for (std::uint32_t slot = 0; slot < kMeterSlots; ++slot) slots.set(slot, nth(levels, slot));
  } else {
    app_->call("scxApp.meters");
  }

  if (stall_frame_ == frames_) app_->call("scxApp.stall");
}

std::expected<FrameResult, std::string> Stress::frame(const FrameGeometry& geometry, bool capture) {
  if (!transport_) {
    if (auto ready = prepare(geometry); !ready) return std::unexpected(ready.error());
  }

  startup::mark("frame_prepared");

  const auto js_before = app_->js_time();
  const auto entries_before = app_->js_entries();
  const auto apply_before = app_->document().apply_time();

  FrameResult result;
  FrameRecord& record = result.record;

  const text::TextCacheStats text_before = font_.cache_stats();
  const tree::LayoutStats layout_before = app_->document().layout_stats();
  const std::uint64_t allocs_before = allocation_count();

  record.index = frames_;
  record.start_ns = now_ns();
  tick();
  record.tick_ns = now_ns() - record.start_ns;
  startup::mark("frame_ticked");

  auto drawn = frames_renderer_.draw({
      .width = geometry.width,
      .height = geometry.height,
      .scale = geometry.scale,
      .clear = kBackground,
      .capture = capture,
      .cull = options_.cull,
  });

  record.end_ns = now_ns();
  record.allocs = allocation_count() - allocs_before;

  if (!drawn) return std::unexpected(drawn.error());
  const FrameTimes& times = frames_renderer_.last_times();
  const gpu::RenderTiming& timing = renderer_->last_timing();
  const tree::LiveSlots& slots = app_->document().live_slots();

  record.js_ns = (app_->js_time() - js_before).count();
  record.js_entries = app_->js_entries() - entries_before;
  record.apply_ns = (app_->document().apply_time() - apply_before).count();
  record.layout_ns = times.layout_ns;
  record.paint_ns = times.paint_ns;
  record.render_ns = times.render_ns;
  record.acquire_ns = timing.acquire_ns;
  record.record_ns = timing.record_ns;
  record.submit_ns = timing.submit_ns;
  record.present_ns = timing.present_ns;
  const tree::PaintStats& painted = frames_renderer_.last_paint();
  const text::TextCacheStats text_after = font_.cache_stats();

  record.visited = painted.visited;
  record.culled = painted.culled;
  record.emitted = painted.emitted;
  record.skipped = painted.skipped;
  record.skipped_nodes = painted.skipped_nodes;
  record.glyphs = painted.glyphs;
  record.runs_before = painted.runs_before;
  record.runs_after = painted.runs_after;
  record.batched = painted.batched ? 1U : 0U;
  record.batch_ns = painted.batch_ns;
  const tree::LayoutStats& layout_after = app_->document().layout_stats();

  record.layout_passes = layout_after.passes - layout_before.passes;
  record.layout_measures = layout_after.measures - layout_before.measures;
  record.text_hits = text_after.hits - text_before.hits;
  record.text_misses = text_after.misses - text_before.misses;
  record.text_evictions = text_after.evictions - text_before.evictions;
  record.atlas_resets = text_after.atlas_resets - text_before.atlas_resets;
  record.text_bytes = text_after.bytes;
  record.text_entries = text_after.entries;
  record.meter = slots.get(0);
  record.playhead = slots.get(kPlayheadSlot);
  result.image = std::move(*drawn);
  ++frames_;

  return result;
}

}  // namespace scx::stress_daw
