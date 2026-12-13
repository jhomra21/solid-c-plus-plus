#pragma once

#include <cstdint>

#include "device.h"

namespace scx::gpu {

/**
 * Dawn's RequestAdapterOptionsLUID (a C++ struct in dawn/native/D3DBackend.h, absent from webgpu.h)
 * with the same layout: a chained struct followed by a Windows LUID.
 */
struct AdapterLuidChain {
  WGPUChainedStruct chain{.next = nullptr, .sType = WGPUSType_RequestAdapterOptionsLUID};
  std::uint32_t luid_low = 0;
  std::int32_t luid_high = 0;
};

/**
 * Defined per platform: points the options at the operating system software adapter (WARP on
 * Windows), because Dawn D3D12 backend returns nothing for forceFallbackAdapter. False when the
 * platform has none.
 */
bool select_software_adapter(WGPURequestAdapterOptions& options, AdapterLuidChain& storage);

/**
 * Defined per platform: points the options at the one hardware GPU the operating system prefers for
 * a high-performance app, found without loading any GPU driver. Dawn then examines only that
 * adapter, not every GPU in the machine. False when the platform cannot say (macOS, or no
 * hardware adapter): the caller then lets Dawn enumerate.
 */
bool select_hardware_adapter(WGPURequestAdapterOptions& options, AdapterLuidChain& storage);

}  // namespace scx::gpu
