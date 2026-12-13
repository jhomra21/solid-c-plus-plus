#pragma once

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <expected>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "device.h"
#include "pipelines.h"

namespace scx::gpu {

constexpr std::uint64_t kMinInstanceBytes = 4096;

/** The smallest power of two, at least kMinInstanceBytes, that holds `needed` bytes. */
inline std::uint64_t grown_capacity(std::uint64_t needed) {
  std::uint64_t capacity = kMinInstanceBytes;

  while (capacity < needed) capacity *= 2;

  return capacity;
}

/** Section starts inside an instance buffer are multiples of this, so a vertex buffer offset is
 * always valid. */
constexpr std::uint64_t kSectionAlignment = 256;

/** Where a frame's two instance lists start in its buffer, and how many bytes it needs. */
struct SectionLayout {
  std::uint64_t rect_offset = 0;
  std::uint64_t glyph_offset = 0;
  std::uint64_t total = 0;
};

inline SectionLayout section_layout(std::uint64_t rect_bytes, std::uint64_t glyph_bytes) {
  const std::uint64_t glyph_offset = kSectionAlignment + ((rect_bytes + kSectionAlignment - 1) /
                                                          kSectionAlignment * kSectionAlignment);

  return {
      .rect_offset = kSectionAlignment,
      .glyph_offset = glyph_offset,
      .total = glyph_offset + glyph_bytes,
  };
}

/** One instance list as the draw binds it: a region of a buffer and the bind group to draw with. */
struct InstanceRange {
  WGPUBuffer buffer = nullptr;
  std::uint64_t offset = 0;
  std::uint64_t size = 0;
  WGPUBindGroup group = nullptr;
};

/**
 * Where one frame's instances are. Both upload strategies return it (mapped slots on Metal,
 * wgpuQueueWriteBuffer elsewhere, D-54), so drawing a run has no branch on how the data got there.
 * The handles stay valid until the frame ends (FrameSlots::release for a slot).
 */
struct FrameBinding {
  InstanceRange rects;
  InstanceRange glyphs;
};

/**
 * What the map callback tells the frame. Dawn runs the callback inside wgpuInstanceProcessEvents,
 * on the thread that calls it. That is the renderer's thread today, so the atomics are not needed
 * for correctness now; they keep the hand-off right (release store, acquire load) if a callback
 * ever runs elsewhere.
 */
struct SlotState {
  /** True while the buffer is mapped for writing, so the CPU owns it. */
  std::atomic<bool> mapped{true};
  /** The WGPUMapAsyncStatus of a map that did not succeed, or 0. Dawn's statuses start at 1. */
  std::atomic<std::uint32_t> failed{0};
};

struct FrameSlot {
  BufferHandle buffer;
  std::uint64_t capacity = 0;
  BindGroupHandle rect_group;
  BindGroupHandle glyph_group;
  std::uint64_t atlas_generation = 0;
  std::uint64_t last_used = 0;
  /**
   * Each map callback owns one reference, so it outlives the slot and the renderer safely.
   * PERF: shared ownership is the point (see map_again in frame_slots.cc); this one is made once
   * per slot, not per frame.
   */
  std::shared_ptr<SlotState> state = std::make_shared<SlotState>();
};

/**
 * Per-frame instance data written straight into mapped Shared buffers (Metal, D-53). One slot is
 * one buffer holding the viewport, the rect instances and the glyph instances, so a frame needs no
 * wgpuQueueWriteBuffer: on Metal that call encodes a blit, and a blit in every frame costs about
 * 72 MB of driver memory. A slot is mapped, written, unmapped for the frame's submit, and mapped
 * again with MapAsync, which Dawn resolves only after the GPU has finished with it.
 *
 * The uploader belongs to the thread that submits frames (D-23), and only that thread pumps
 * instance events (wgpuInstanceProcessEvents), so map callbacks run there. It is not thread safe.
 */
class FrameSlots {
 public:
  /**
   * Writes one frame. Needs a device with mappable_instances. Fails at once if the device is lost
   * or a map failed. Returns an empty optional when every slot is still in flight after 50 ms (a
   * GPU slower than the loop feeds it): the caller then writes this frame another way.
   */
  std::expected<std::optional<FrameBinding>, std::string> write(const GpuDevice& gpu,
                                                                const Pipelines& pipelines,
                                                                std::span<const std::byte> globals,
                                                                std::span<const std::byte> rects,
                                                                std::span<const std::byte> glyphs);

  /** Call after the frame's submit (or when the frame is abandoned): maps the slot again. */
  void release();

  std::size_t size() const { return slots_.size(); }

  /** Test hook (SCX_TEST_HOLD_SLOTS): release() leaves slots unmapped, so the ring runs dry. */
  void hold_for_test(bool hold) { hold_ = hold; }

 private:
  /** A mapped slot; null when every slot stayed busy past the wait. */
  std::expected<FrameSlot*, std::string> acquire(const GpuDevice& gpu);
  std::optional<std::string> check_health(const GpuDevice& gpu);
  FrameSlot* most_recent_mapped();
  void drop_idle(const FrameSlot* keep);
  static void replace_buffer(const GpuDevice& gpu, FrameSlot& slot, std::uint64_t capacity);

  // unique_ptr keeps each slot's address, and the map callbacks only hold its shared flag.
  std::vector<std::unique_ptr<FrameSlot>> slots_;
  FrameSlot* current_ = nullptr;
  std::uint64_t clock_ = 0;
  bool hold_ = false;
};

}  // namespace scx::gpu
