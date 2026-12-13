#pragma once

#include <cstdint>
#include <expected>
#include <memory>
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

/** Where one frame's data sits after FrameSlots::write. The pointers are valid until release(). */
struct FrameBinding {
  WGPUBuffer buffer = nullptr;
  std::uint64_t rect_offset = 0;
  std::uint64_t glyph_offset = 0;
  WGPUBindGroup rect_group = nullptr;
  WGPUBindGroup glyph_group = nullptr;
};

struct FrameSlot {
  BufferHandle buffer;
  std::uint64_t capacity = 0;
  BindGroupHandle rect_group;
  BindGroupHandle glyph_group;
  std::uint64_t atlas_generation = 0;
  std::uint64_t last_used = 0;
  /** True while the buffer is mapped for writing, so the CPU owns it. Set by the map callback. */
  std::shared_ptr<bool> mapped = std::make_shared<bool>(true);
};

/**
 * Per-frame instance data written straight into mapped Shared buffers (Metal, D-53). One slot is
 * one buffer holding the viewport, the rect instances and the glyph instances, so a frame needs no
 * wgpuQueueWriteBuffer: on Metal that call encodes a blit, and a blit in every frame costs about
 * 72 MB of driver memory. A slot is mapped, written, unmapped for the frame's submit, and mapped
 * again with MapAsync, which Dawn resolves only after the GPU has finished with it. Not thread
 * safe; use it from the renderer's thread.
 */
class FrameSlots {
 public:
  /** Writes one frame. Needs a device with mappable_instances. Waits only if every slot is busy. */
  std::expected<FrameBinding, std::string> write(const GpuDevice& gpu, const Pipelines& pipelines,
                                                 std::span<const float> globals,
                                                 std::span<const float> rects,
                                                 std::span<const float> glyphs);

  /** Call after the frame's submit (or when the frame is abandoned): maps the slot again. */
  void release();

  std::size_t size() const { return slots_.size(); }

 private:
  FrameSlot* acquire(const GpuDevice& gpu);
  static void replace_buffer(const GpuDevice& gpu, FrameSlot& slot, std::uint64_t capacity);

  // unique_ptr keeps each slot's address, and the map callbacks only hold its shared flag.
  std::vector<std::unique_ptr<FrameSlot>> slots_;
  FrameSlot* current_ = nullptr;
  std::uint64_t clock_ = 0;
};

}  // namespace scx::gpu
