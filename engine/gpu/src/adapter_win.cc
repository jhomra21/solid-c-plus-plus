#include <dxgi1_4.h>

#include <memory>

#include "device.h"

namespace scx::gpu {

namespace {

template <typename Interface>
struct ComRelease {
  void operator()(Interface* object) const { object->Release(); }
};

template <typename Interface>
using ComPtr = std::unique_ptr<Interface, ComRelease<Interface>>;

}  // namespace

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
