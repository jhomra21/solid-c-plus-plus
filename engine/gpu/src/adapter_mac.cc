#include "adapter.h"

namespace scx::gpu {

// macOS has no operating system software adapter: Metal runs on the GPU only.
bool select_hardware_adapter(WGPURequestAdapterOptions& /*options*/,
                             AdapterLuidChain& /*storage*/) {
  return false;
}

bool select_software_adapter(WGPURequestAdapterOptions& /*options*/,
                             AdapterLuidChain& /*storage*/) {
  return false;
}

}  // namespace scx::gpu
