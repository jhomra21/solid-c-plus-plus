#include "frame_slots.h"

#include <algorithm>
#include <chrono>
#include <cstring>
#include <thread>
#include <utility>

namespace scx::gpu {

namespace {

constexpr std::size_t kMaxSlots = 8;

/** A few frame times: a slot that has not come back by then is not coming back soon. */
constexpr int kSlotWaitTimeoutMs = 50;

/** A mapped slot unused for this many frames is dropped, so a burst does not keep the whole ring.
 */
constexpr std::uint64_t kIdleFramesBeforeDrop = 120;

constexpr std::uint64_t kSectionAlignment = 256;

std::uint64_t aligned(std::uint64_t bytes) {
  return (bytes + kSectionAlignment - 1) / kSectionAlignment * kSectionAlignment;
}

// PERF: shared ownership is the point. A map callback can run after its slot, or the renderer, is
// gone and must keep the flags alive. The cost is one heap cell per map_again call, once per frame
// on Metal.
using SharedSlotState = std::shared_ptr<SlotState>;

SharedSlotState make_slot_state() {
  // PERF: see SharedSlotState; this runs when a slot gets a new buffer, not per frame.
  return std::make_shared<SlotState>();
}

void map_again(const FrameSlot& slot) {
  // The callback owns one reference to the state, so it is safe even if the renderer is gone first.
  auto* state = new SharedSlotState(slot.state);

  const WGPUBufferMapCallbackInfo callback{
      .mode = WGPUCallbackMode_AllowProcessEvents,
      .callback =
          [](WGPUMapAsyncStatus status, WGPUStringView /*message*/, auto* user1, auto* /*user2*/) {
            // SAFETY: userdata1 is the heap shared_ptr made above; this is its one and only call.
            const std::unique_ptr<SharedSlotState> owner(static_cast<SharedSlotState*>(user1));
            SlotState& slot_state = **owner;

            if (status == WGPUMapAsyncStatus_Success) {
              slot_state.mapped.store(true, std::memory_order_release);
            } else {
              slot_state.failed.store(static_cast<std::uint32_t>(status),
                                      std::memory_order_release);
            }
          },
      .userdata1 = state,
  };

  wgpuBufferMapAsync(slot.buffer.get(), WGPUMapMode_Write, 0, slot.capacity, callback);
}

void copy_sections(std::uint8_t* bytes, std::span<const float> globals,
                   std::span<const float> rects, std::span<const float> glyphs,
                   std::uint64_t rect_offset, std::uint64_t glyph_offset) {
  std::memcpy(bytes, globals.data(), globals.size_bytes());

  if (!rects.empty()) std::memcpy(bytes + rect_offset, rects.data(), rects.size_bytes());

  if (!glyphs.empty()) std::memcpy(bytes + glyph_offset, glyphs.data(), glyphs.size_bytes());
}

/** The bind groups read the viewport from the slot's own buffer, so they follow it and the atlas.
 */
void refresh_groups(const GpuDevice& gpu, const Pipelines& pipelines, FrameSlot& slot) {
  if (!slot.rect_group) slot.rect_group = make_rect_group(gpu, pipelines, slot.buffer.get());
  const bool stale = !slot.glyph_group || slot.atlas_generation != pipelines.atlas_generation;

  if (pipelines.glyph_group && stale) {
    slot.glyph_group = make_glyph_group(gpu, pipelines, slot.buffer.get());
    slot.atlas_generation = pipelines.atlas_generation;
  }
}

/** Forgets a slot whose map failed: the next write makes a fresh buffer, mapped at creation. */
void reset_failed(FrameSlot& slot) {
  slot.buffer.reset();
  slot.capacity = 0;
  slot.rect_group.reset();
  slot.glyph_group.reset();
  slot.state = make_slot_state();
}

}  // namespace

void FrameSlots::replace_buffer(const GpuDevice& gpu, FrameSlot& slot, std::uint64_t capacity) {
  WGPUBufferDescriptor descriptor = WGPU_BUFFER_DESCRIPTOR_INIT;

  descriptor.label = view_of("frame slot");
  descriptor.usage = WGPUBufferUsage_Vertex | WGPUBufferUsage_Uniform | WGPUBufferUsage_MapWrite;
  descriptor.size = capacity;
  descriptor.mappedAtCreation = WGPU_TRUE;
  slot.buffer.reset(wgpuDeviceCreateBuffer(gpu.device.get(), &descriptor));
  slot.capacity = capacity;
  slot.rect_group.reset();
  slot.glyph_group.reset();
  slot.atlas_generation = 0;
  slot.state = make_slot_state();
}

/** A lost device or a failed map cannot recover by waiting, so the frame fails at once. */
std::optional<std::string> FrameSlots::check_health(const GpuDevice& gpu) {
  if (gpu.errors->lost()) return "the GPU device was lost: " + gpu.errors->lost_message();

  for (const auto& slot : slots_) {
    const std::uint32_t failed = slot->state->failed.load(std::memory_order_acquire);

    if (failed == 0) continue;
    reset_failed(*slot);

    return "mapping a frame buffer failed (WGPUMapAsyncStatus " + std::to_string(failed) +
           "): " + gpu.errors->first();
  }

  return std::nullopt;
}

/** The most recently used mapped slot, so a steady load stays on a few slots. */
FrameSlot* FrameSlots::most_recent_mapped() {
  FrameSlot* best = nullptr;

  for (const auto& slot : slots_) {
    if (!slot->state->mapped.load(std::memory_order_acquire)) continue;

    if (best == nullptr || slot->last_used > best->last_used) best = slot.get();
  }

  return best;
}

void FrameSlots::drop_idle(const FrameSlot* keep) {
  // Only mapped slots go: a slot in flight still has the GPU reading its buffer.
  std::erase_if(slots_, [&](const std::unique_ptr<FrameSlot>& slot) {
    return slot.get() != keep && slot->state->mapped.load(std::memory_order_acquire) &&
           clock_ - slot->last_used > kIdleFramesBeforeDrop;
  });
}

std::expected<FrameSlot*, std::string> FrameSlots::acquire(const GpuDevice& gpu) {
  const auto deadline =
      std::chrono::steady_clock::now() + std::chrono::milliseconds(kSlotWaitTimeoutMs);

  while (true) {
    wgpuInstanceProcessEvents(gpu.instance.get());

    if (auto problem = check_health(gpu)) return std::unexpected(*problem);

    if (FrameSlot* ready = most_recent_mapped()) {
      drop_idle(ready);

      return ready;
    }

    if (slots_.size() < kMaxSlots) {
      slots_.push_back(std::make_unique<FrameSlot>());

      return slots_.back().get();
    }

    if (std::chrono::steady_clock::now() > deadline) return nullptr;

    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
}

std::expected<std::optional<FrameBinding>, std::string> FrameSlots::write(
    const GpuDevice& gpu, const Pipelines& pipelines, std::span<const float> globals,
    std::span<const float> rects, std::span<const float> glyphs) {
  const std::uint64_t rect_offset = kSectionAlignment;
  const std::uint64_t glyph_offset = rect_offset + aligned(rects.size_bytes());
  const std::uint64_t needed = glyph_offset + glyphs.size_bytes();
  const auto acquired = acquire(gpu);

  if (!acquired) return std::unexpected(acquired.error());
  FrameSlot* slot = *acquired;

  if (slot == nullptr) return std::optional<FrameBinding>();

  if (!slot->buffer || slot->capacity < needed) replace_buffer(gpu, *slot, grown_capacity(needed));

  if (!slot->buffer) return std::unexpected("cannot create a frame buffer: " + gpu.errors->first());

  // SAFETY: the buffer is mapped for writing over its whole capacity, which holds `needed` bytes.
  auto* bytes =
      static_cast<std::uint8_t*>(wgpuBufferGetMappedRange(slot->buffer.get(), 0, slot->capacity));

  if (bytes == nullptr) return std::unexpected("cannot map a frame buffer: " + gpu.errors->first());
  copy_sections(bytes, globals, rects, glyphs, rect_offset, glyph_offset);
  wgpuBufferUnmap(slot->buffer.get());
  slot->state->mapped.store(false, std::memory_order_release);
  refresh_groups(gpu, pipelines, *slot);

  current_ = slot;
  slot->last_used = ++clock_;

  return std::optional<FrameBinding>(FrameBinding{
      .buffer = slot->buffer.get(),
      .rect_offset = rect_offset,
      .glyph_offset = glyph_offset,
      .rect_group = slot->rect_group.get(),
      .glyph_group = slot->glyph_group.get(),
  });
}

void FrameSlots::release() {
  const FrameSlot* slot = std::exchange(current_, nullptr);

  if (slot == nullptr || hold_) return;
  map_again(*slot);
}

}  // namespace scx::gpu
