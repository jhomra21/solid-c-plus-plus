#include "frame_slots.h"

#include <algorithm>
#include <cstring>
#include <utility>

namespace scx::gpu {

namespace {

constexpr std::size_t kMaxSlots = 8;
constexpr int kSlotWaitTimeoutMs = 20000;
constexpr std::uint64_t kSectionAlignment = 256;

std::uint64_t aligned(std::uint64_t bytes) {
  return (bytes + kSectionAlignment - 1) / kSectionAlignment * kSectionAlignment;
}

void map_again(const FrameSlot& slot) {
  // The callback owns one reference to the flag, so it is safe even if the renderer is gone first.
  auto* flag = new std::shared_ptr<bool>(slot.mapped);

  const WGPUBufferMapCallbackInfo callback{
      .mode = WGPUCallbackMode_AllowProcessEvents,
      .callback =
          [](WGPUMapAsyncStatus status, WGPUStringView /*message*/, auto* user1, auto* /*user2*/) {
            // SAFETY: userdata1 is the heap shared_ptr made above; this is its one and only call.
            const std::unique_ptr<std::shared_ptr<bool>> owner(
                static_cast<std::shared_ptr<bool>*>(user1));

            if (status == WGPUMapAsyncStatus_Success) **owner = true;
          },
      .userdata1 = flag,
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
  slot.mapped = std::make_shared<bool>(true);
}

FrameSlot* FrameSlots::acquire(const GpuDevice& gpu) {
  wgpuInstanceProcessEvents(gpu.instance.get());

  // The oldest mapped slot first, so the ring cycles instead of reusing one slot.
  FrameSlot* best = nullptr;

  for (const auto& slot : slots_) {
    if (*slot->mapped && (best == nullptr || slot->last_used < best->last_used)) best = slot.get();
  }

  if (best != nullptr) return best;

  if (slots_.size() < kMaxSlots) {
    slots_.push_back(std::make_unique<FrameSlot>());

    return slots_.back().get();
  }

  // Every slot is still in flight: wait for the one used longest ago.
  const auto by_age = [](const auto& slot) { return slot->last_used; };
  FrameSlot* oldest = std::ranges::min_element(slots_, {}, by_age)->get();

  return pump_events(gpu.instance.get(), *oldest->mapped, kSlotWaitTimeoutMs) ? oldest : nullptr;
}

std::expected<FrameBinding, std::string> FrameSlots::write(const GpuDevice& gpu,
                                                           const Pipelines& pipelines,
                                                           std::span<const float> globals,
                                                           std::span<const float> rects,
                                                           std::span<const float> glyphs) {
  const std::uint64_t rect_offset = kSectionAlignment;
  const std::uint64_t glyph_offset = rect_offset + aligned(rects.size_bytes());
  const std::uint64_t needed = glyph_offset + glyphs.size_bytes();
  FrameSlot* slot = acquire(gpu);

  if (slot == nullptr) return std::unexpected("no frame slot came back from the GPU in time");

  if (!slot->buffer || slot->capacity < needed) replace_buffer(gpu, *slot, grown_capacity(needed));

  if (!slot->buffer) return std::unexpected("cannot create a frame buffer: " + gpu.errors->first());

  // SAFETY: the buffer is mapped for writing over its whole capacity, which holds `needed` bytes.
  auto* bytes =
      static_cast<std::uint8_t*>(wgpuBufferGetMappedRange(slot->buffer.get(), 0, slot->capacity));

  if (bytes == nullptr) return std::unexpected("cannot map a frame buffer: " + gpu.errors->first());
  copy_sections(bytes, globals, rects, glyphs, rect_offset, glyph_offset);
  wgpuBufferUnmap(slot->buffer.get());
  *slot->mapped = false;
  refresh_groups(gpu, pipelines, *slot);

  current_ = slot;
  slot->last_used = ++clock_;

  return FrameBinding{
      .buffer = slot->buffer.get(),
      .rect_offset = rect_offset,
      .glyph_offset = glyph_offset,
      .rect_group = slot->rect_group.get(),
      .glyph_group = slot->glyph_group.get(),
  };
}

void FrameSlots::release() {
  if (current_ == nullptr) return;
  map_again(*std::exchange(current_, nullptr));
}

}  // namespace scx::gpu
