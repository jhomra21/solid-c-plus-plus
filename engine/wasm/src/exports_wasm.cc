#include <emscripten/emscripten.h>

#include <array>
#include <bit>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "scx/core/color.h"
#include "scx/core/nth.h"
#include "scx/tree/schema.h"
#include "scx/wasm/web_engine_wasm.h"

/*
 * The functions JS calls (engine/wasm/web/wasm-host.ts is the one caller). Everything crosses as
 * numbers and as pointers into the module's own memory: JS builds typed-array views over
 * HEAPU8.buffer at the pointers scx_ops_ptr and its siblings return, so no op is copied. Memory may
 * grow during any call that allocates, which detaches the old buffer: JS must build its views again
 * after a call and never keep one across a call it does not control (wasm-host.ts does this).
 */

namespace {

using scx::wasm::Stat;
using scx::wasm::WebEngine;

/** Scratch slot the engine sets to 1 once it refused a batch; engine/js-host/host_bridge.h has the
 * native twin. */
constexpr std::size_t kScratchBroken = 9;

struct State {
  std::unique_ptr<WebEngine> engine;
  std::vector<scx::text::FontData> fonts;
  std::array<double, 16> scratch{};
  std::string text;
  std::string error;
  scx::tree::ApplyResult last_apply;
};

State& state() {
  static State instance;

  return instance;
}

/** A pointer into this module's memory, which is a 32-bit number to JS. */
template <typename T>
std::uint32_t address_of(const T* pointer) {
  // SAFETY: wasm32 pointers are 32 bits wide; the page reads this as an offset into HEAPU8.
  return static_cast<std::uint32_t>(std::bit_cast<std::uintptr_t>(pointer));
}

int fail(const std::string& message) {
  state().error = message;

  return 1;
}

}  // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE int scx_add_font(const std::uint8_t* data, std::uint32_t size,
                                      std::uint32_t weight) {
  state().fonts.push_back({
      .bytes = std::vector<std::uint8_t>(data, data + size),
      .weight = weight,
      .label = "font weight " + std::to_string(weight),
  });

  return 0;
}

EMSCRIPTEN_KEEPALIVE int scx_create(std::uint32_t op_words, std::uint32_t string_bytes,
                                    std::uint32_t atlas_side, std::uint32_t clear_rgba,
                                    std::uint32_t use_gpu, std::uint32_t width_px,
                                    std::uint32_t height_px) {
  State& self = state();

  if (self.engine) return fail("scx_create was called twice");

  auto made = WebEngine::create(
      {
          .op_words = op_words,
          .string_bytes = string_bytes,
          .atlas_side = atlas_side,
          .clear = scx::unpack_rgba8(clear_rgba),
          .gpu = use_gpu != 0,
          .pixels = {.width = width_px, .height = height_px},
      },
      std::move(self.fonts));

  self.fonts.clear();

  if (!made) return fail(made.error());
  self.engine = std::move(*made);

  return 0;
}

EMSCRIPTEN_KEEPALIVE const char* scx_error() { return state().error.c_str(); }

EMSCRIPTEN_KEEPALIVE std::uint32_t scx_protocol_version() { return scx::tree::kProtocolVersion; }

EMSCRIPTEN_KEEPALIVE std::uint32_t scx_ops_ptr() {
  return address_of(state().engine->document().buffer().words().data());
}

EMSCRIPTEN_KEEPALIVE std::uint32_t scx_ops_words() {
  return static_cast<std::uint32_t>(state().engine->document().buffer().words().size());
}

EMSCRIPTEN_KEEPALIVE std::uint32_t scx_strings_ptr() {
  return address_of(state().engine->document().buffer().strings().data());
}

EMSCRIPTEN_KEEPALIVE std::uint32_t scx_strings_bytes() {
  return static_cast<std::uint32_t>(state().engine->document().buffer().strings().size());
}

EMSCRIPTEN_KEEPALIVE std::uint32_t scx_events_ptr() {
  return address_of(state().engine->events().words().data());
}

EMSCRIPTEN_KEEPALIVE std::uint32_t scx_events_words() {
  return static_cast<std::uint32_t>(state().engine->events().words().size());
}

/** Records waiting in the event buffer. */
EMSCRIPTEN_KEEPALIVE std::uint32_t scx_events_pending() {
  return static_cast<std::uint32_t>(state().engine->events().size());
}

/** 0 when the event buffer's header and records are sound; else 1, and scx_events_problem says
 * what. */
EMSCRIPTEN_KEEPALIVE int scx_events_check() {
  State& self = state();

  self.text = self.engine->events().check();

  return self.text.empty() ? 0 : 1;
}

EMSCRIPTEN_KEEPALIVE const char* scx_events_problem() { return state().text.c_str(); }

/** Forgets every record: after a dispatch, or after a broken header. */
EMSCRIPTEN_KEEPALIVE void scx_events_clear() { state().engine->events().clear(); }

/** Records the host dropped (JS writes it into scratch[8]) are read from there; the engine's own
 * count of records lost to a full buffer is returned and set back to 0. */
EMSCRIPTEN_KEEPALIVE std::uint32_t scx_events_take_dropped() {
  return state().engine->events().take_dropped();
}

/** Routes a pointer input (0 down, 1 up, 2 cancel); returns how many records it made. */
EMSCRIPTEN_KEEPALIVE std::uint32_t scx_pointer(std::uint32_t kind, float x, float y,
                                               std::uint32_t time_ms) {
  auto input_kind = scx::tree::PointerInput::Kind::kCancel;

  if (kind == 0) input_kind = scx::tree::PointerInput::Kind::kDown;

  if (kind == 1) input_kind = scx::tree::PointerInput::Kind::kUp;

  return state().engine->pointer(input_kind, x, y, time_ms);
}

/** The id of the topmost node at the point, or 0. Applies and lays out first. */
EMSCRIPTEN_KEEPALIVE std::uint32_t scx_hit_test(float x, float y) {
  return state().engine->hit_test(x, y);
}

EMSCRIPTEN_KEEPALIVE std::uint32_t scx_scratch_ptr() { return address_of(state().scratch.data()); }

EMSCRIPTEN_KEEPALIVE int scx_flush_chunk() {
  scx::tree::Document& document = state().engine->document();

  return document.flush_chunk(document.buffer()) ? 1 : 0;
}

/** 0 applied, 1 pending (nothing committed), 2 rejected: scx_apply_reason and scx_apply_detail say
 * why. */
EMSCRIPTEN_KEEPALIVE int scx_apply() {
  State& self = state();

  self.last_apply = self.engine->apply();

  // The engine refused a batch: JS is ahead of it and tells its writers to stop (D-61 Q5).
  if (self.last_apply.status == scx::tree::ApplyStatus::kRejected) {
    scx::nth(self.scratch, kScratchBroken) = 1;
  }

  return static_cast<int>(self.last_apply.status);
}

EMSCRIPTEN_KEEPALIVE const char* scx_apply_reason() {
  State& self = state();

  self.text = std::string(scx::tree::reason_name(self.last_apply.reason));

  return self.text.c_str();
}

EMSCRIPTEN_KEEPALIVE const char* scx_apply_detail() { return state().last_apply.detail.c_str(); }

EMSCRIPTEN_KEEPALIVE void scx_set_viewport(float width, float height, float scale) {
  state().engine->set_viewport(width, height, scale);
}

/** Applies and lays out, then writes [x, y, width, height] into the scratch doubles. 1 or 0. */
EMSCRIPTEN_KEEPALIVE int scx_measure(std::uint32_t id) {
  State& self = state();
  std::array<double, 4> rect{};

  if (!self.engine->measure(id, rect)) return 0;

  for (std::size_t index = 0; index < rect.size(); ++index) {
    scx::nth(self.scratch, index) = scx::nth(rect, index);
  }

  return 1;
}

/** The rect of the element with this key, relative to its parent, in the scratch doubles. */
EMSCRIPTEN_KEEPALIVE int scx_key_rect(const char* key) {
  State& self = state();
  std::array<double, 4> rect{};

  if (!self.engine->key_rect(key, rect)) return 0;

  for (std::size_t index = 0; index < rect.size(); ++index) {
    scx::nth(self.scratch, index) = scx::nth(rect, index);
  }

  return 1;
}

EMSCRIPTEN_KEEPALIVE void scx_live_set(std::uint32_t slot, float value) {
  state().engine->document().live_slots().set(slot, value);
}

EMSCRIPTEN_KEEPALIVE void scx_layout() { state().engine->layout(); }

/** 0 when the frame was drawn; scx_error says why not. */
EMSCRIPTEN_KEEPALIVE int scx_frame() {
  const auto drawn = state().engine->frame();

  return drawn ? 0 : fail(drawn.error());
}

/** Lays out and returns the tree as JSON; the string stays valid until the next call that returns
 * text. */
EMSCRIPTEN_KEEPALIVE const char* scx_tree_dump() {
  State& self = state();

  self.text = self.engine->dump();

  return self.text.c_str();
}

/** The next scx_frame also copies its render target to a buffer. Read the result with scx_capture_*
 * after the page has returned to the event loop (the mapping finishes there). */
EMSCRIPTEN_KEEPALIVE void scx_capture_request() { state().engine->request_capture(); }

/** 1 when the captured frame is ready: scx_capture_ptr, scx_capture_width and scx_capture_height
 * describe tightly packed RGBA8. */
EMSCRIPTEN_KEEPALIVE int scx_capture_ready() {
  return state().engine->capture() == nullptr ? 0 : 1;
}

EMSCRIPTEN_KEEPALIVE std::uint32_t scx_capture_ptr() {
  const scx::gpu::Image* image = state().engine->capture();

  return image == nullptr ? 0 : address_of(image->rgba.data());
}

EMSCRIPTEN_KEEPALIVE std::uint32_t scx_capture_width() {
  const scx::gpu::Image* image = state().engine->capture();

  return image == nullptr ? 0 : image->size.width;
}

EMSCRIPTEN_KEEPALIVE std::uint32_t scx_capture_height() {
  const scx::gpu::Image* image = state().engine->capture();

  return image == nullptr ? 0 : image->size.height;
}

EMSCRIPTEN_KEEPALIVE double scx_stat(std::uint32_t which) {
  if (which >= static_cast<std::uint32_t>(Stat::kCount)) return 0;

  return state().engine->stat(static_cast<Stat>(which));
}

EMSCRIPTEN_KEEPALIVE const char* scx_adapter() {
  State& self = state();
  const scx::gpu::AdapterInfo* info = self.engine->adapter();

  self.text = info == nullptr ? std::string() : info->description + " | " + info->kind;

  return self.text.c_str();
}

EMSCRIPTEN_KEEPALIVE const char* scx_gpu_error() {
  State& self = state();

  self.text = self.engine->gpu_error();

  return self.text.c_str();
}

}  // extern "C"
