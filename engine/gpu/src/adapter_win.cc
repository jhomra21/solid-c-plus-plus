#include <dxgi1_6.h>

#include <memory>

#include "adapter.h"

namespace scx::gpu {

namespace {

template <typename Interface>
struct ComRelease {
  void operator()(Interface* object) const { object->Release(); }
};

template <typename Interface>
using ComPtr = std::unique_ptr<Interface, ComRelease<Interface>>;

}  // namespace

bool select_hardware_adapter(WGPURequestAdapterOptions& options, AdapterLuidChain& storage) {
  IDXGIFactory6* raw_factory = nullptr;

  if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&raw_factory)))) return false;
  const ComPtr<IDXGIFactory6> factory(raw_factory);
  IDXGIAdapter1* raw_adapter = nullptr;

  // The GPU Windows itself would give a high-performance app, found without loading any driver.
  if (FAILED(factory->EnumAdapterByGpuPreference(0, DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE,
                                                 IID_PPV_ARGS(&raw_adapter)))) {
    return false;
  }

  const ComPtr<IDXGIAdapter1> adapter(raw_adapter);
  DXGI_ADAPTER_DESC1 desc{};

  if (FAILED(adapter->GetDesc1(&desc)) ||
      (desc.Flags & static_cast<UINT>(DXGI_ADAPTER_FLAG_SOFTWARE)) != 0) {
    return false;
  }

  storage.luid_low = desc.AdapterLuid.LowPart;
  storage.luid_high = desc.AdapterLuid.HighPart;
  options.nextInChain = &storage.chain;

  return true;
}

bool select_software_adapter(WGPURequestAdapterOptions& options, AdapterLuidChain& storage) {
  IDXGIFactory4* raw_factory = nullptr;

  if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&raw_factory)))) return false;
  const ComPtr<IDXGIFactory4> factory(raw_factory);
  IDXGIAdapter* raw_adapter = nullptr;

  if (FAILED(factory->EnumWarpAdapter(IID_PPV_ARGS(&raw_adapter)))) return false;
  const ComPtr<IDXGIAdapter> adapter(raw_adapter);
  DXGI_ADAPTER_DESC desc{};

  if (FAILED(adapter->GetDesc(&desc))) return false;
  storage.luid_low = desc.AdapterLuid.LowPart;
  storage.luid_high = desc.AdapterLuid.HighPart;
  options.nextInChain = &storage.chain;
  options.backendType = WGPUBackendType_D3D12;
  options.forceFallbackAdapter = 0;

  return true;
}

}  // namespace scx::gpu
