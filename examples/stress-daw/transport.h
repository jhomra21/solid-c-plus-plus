#pragma once

#include <array>
#include <cstdint>

namespace scx::stress_daw {

/** The scene's counts. app/config.ts has the same numbers; the E2E test compares the two. */
inline constexpr std::uint32_t kTracks = 30;
inline constexpr std::uint32_t kClips = 2000;
inline constexpr std::uint32_t kRows = 10000;

/** Live slots: two meter bars per track, then the playhead and the two scroll offsets. */
inline constexpr std::uint32_t kMeterSlots = kTracks * 2;
inline constexpr std::uint32_t kPlayheadSlot = kMeterSlots;
inline constexpr std::uint32_t kScrollXSlot = kMeterSlots + 1;
inline constexpr std::uint32_t kScrollYSlot = kMeterSlots + 2;

/** Points travelled each frame at speed 1. */
inline constexpr double kPlayheadStep = 3;
inline constexpr double kScrollXStep = 5;
inline constexpr double kScrollYStep = 11;

/**
 * A position that goes back and forth between 0 and `extent` as `distance` grows, so a scroll that
 * advances by a fixed amount each frame never leaves the content. An extent of 0 or less gives 0.
 */
double ping_pong(double distance, double extent);

/**
 * The meters' levels: the C++ twin of app/meters.ts, which is the same mulberry32 generator and
 * the same fall. The live-slot variant writes these into slots; the signal variant has JS compute
 * them, and the E2E test shows the two paint the same pixels.
 */
class MeterModel {
 public:
  explicit MeterModel(std::uint32_t seed) : state_(seed) {}

  /** Advances every bar by one frame and returns the levels in slot order. */
  const std::array<float, kMeterSlots>& step();

 private:
  double next();

  std::uint32_t state_;
  std::array<double, kMeterSlots> levels_{};
  std::array<float, kMeterSlots> output_{};
};

/** How far each moving thing can go, in points. Read from the laid-out tree. */
struct Extents {
  double playhead = 0;
  double scroll_x = 0;
  double scroll_y = 0;
};

/** The three transport values a frame writes into slots. */
struct TransportValues {
  float playhead = 0;
  float scroll_x = 0;
  float scroll_y = 0;
};

/** The playhead and the scroll offsets as a function of the frame number. */
class Transport {
 public:
  Transport(const Extents& extents, double speed) : extents_(extents), speed_(speed) {}

  TransportValues at(std::uint64_t frame) const;
  const Extents& extents() const { return extents_; }

 private:
  Extents extents_;
  double speed_;
};

}  // namespace scx::stress_daw
