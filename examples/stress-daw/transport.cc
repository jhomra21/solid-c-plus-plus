#include "transport.h"

#include <algorithm>
#include <cmath>

#include "scx/core/nth.h"

namespace scx::stress_daw {

namespace {

constexpr std::uint32_t kMulberryStep = 0x6D2B79F5U;
constexpr double kUint32Range = 4294967296.0;

/** How far a bar falls each frame when the new random value is lower. */
constexpr double kFallPerFrame = 0.05;

}  // namespace

double ping_pong(double distance, double extent) {
  if (extent <= 0) return 0;
  const double round_trip = 2 * extent;
  const double along = std::fmod(distance, round_trip);

  return along <= extent ? along : round_trip - along;
}

double MeterModel::next() {
  state_ += kMulberryStep;
  std::uint32_t mixed = (state_ ^ (state_ >> 15U)) * (state_ | 1U);

  mixed ^= mixed + ((mixed ^ (mixed >> 7U)) * (mixed | 61U));

  return static_cast<double>(mixed ^ (mixed >> 14U)) / kUint32Range;
}

const std::array<float, kMeterSlots>& MeterModel::step() {
  for (std::size_t slot = 0; slot < kMeterSlots; ++slot) {
    double& level = nth(levels_, slot);

    level = std::max(next(), level - kFallPerFrame);
    nth(output_, slot) = static_cast<float>(level);
  }

  return output_;
}

TransportValues Transport::at(std::uint64_t frame) const {
  const auto travelled = static_cast<double>(frame) * speed_;

  return {
      .playhead = static_cast<float>(ping_pong(travelled * kPlayheadStep, extents_.playhead)),
      .scroll_x = static_cast<float>(ping_pong(travelled * kScrollXStep, extents_.scroll_x)),
      .scroll_y = static_cast<float>(ping_pong(travelled * kScrollYStep, extents_.scroll_y)),
  };
}

}  // namespace scx::stress_daw
