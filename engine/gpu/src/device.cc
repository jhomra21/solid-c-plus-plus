#include "device.h"

#include <algorithm>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string_view>
#include <thread>
#include <vector>

namespace scx::gpu {

namespace {

constexpr int kRequestTimeoutMs = 20000;

struct AdapterRequest {
  bool done = false;
  WGPURequestAdapterStatus status = WGPURequestAdapterStatus_Error;
  AdapterHandle adapter;
  std::string message;
};

struct DeviceRequest {
  bool done = false;
  WGPURequestDeviceStatus status = WGPURequestDeviceStatus_Error;
  DeviceHandle device;
  std::string message;
};

std::string_view describe_kind(WGPUAdapterType type) {
  switch (type) {
    case WGPUAdapterType_DiscreteGPU:
      return "discrete";
    case WGPUAdapterType_IntegratedGPU:
      return "integrated";
    case WGPUAdapterType_CPU:
      return "software";
    default:
      return "unknown";
  }
}

std::string_view describe_backend(WGPUBackendType type) {
  switch (type) {
    case WGPUBackendType_D3D12:
      return "D3D12";
    case WGPUBackendType_D3D11:
      return "D3D11";
    case WGPUBackendType_Metal:
      return "Metal";
    case WGPUBackendType_Vulkan:
      return "Vulkan";
    default:
      return "other";
  }
}

AdapterInfo read_adapter_info(WGPUAdapter adapter) {
  WGPUAdapterInfo raw{
      .backendType = WGPUBackendType_Undefined,
      .adapterType = WGPUAdapterType_Unknown,
  };

  AdapterInfo info;

  if (wgpuAdapterGetInfo(adapter, &raw) == WGPUStatus_Success) {
    // Dawn puts the driver version in `description`; `device` is the marketing name.
    info.description = to_string(raw.device);

    if (info.description.empty()) info.description = to_string(raw.description);

    if (const std::string vendor = to_string(raw.vendor); !vendor.empty())
      info.description += " [" + vendor + "]";
    info.backend = std::string(describe_backend(raw.backendType));
    info.kind = std::string(describe_kind(raw.adapterType));
  }

  wgpuAdapterInfoFreeMembers(raw);

  return info;
}

std::string_view environment(const char* name) {
  const char* value = std::getenv(name);

  return value == nullptr ? std::string_view() : std::string_view(value);
}

std::expected<WGPUBackendType, std::string> backend_type(Backend backend) {
  if (backend == Backend::kDefault) {
    const std::string_view named = environment("SCX_GPU_BACKEND");

    if (named.empty()) return WGPUBackendType_Undefined;

    if (named == "d3d12") return WGPUBackendType_D3D12;

    if (named == "d3d11") return WGPUBackendType_D3D11;

    return std::unexpected("SCX_GPU_BACKEND must be d3d12 or d3d11, not \"" + std::string(named) +
                           "\"");
  }

  return backend == Backend::kD3D11 ? WGPUBackendType_D3D11 : WGPUBackendType_D3D12;
}

bool fxc_requested(ShaderCompiler compiler) {
  if (compiler == ShaderCompiler::kDefault) {
    return environment("SCX_D3D_COMPILER") != "dxc";
  }

  return compiler == ShaderCompiler::kFxc;
}

/** Asks for one adapter. `fallback` selects the operating system software adapter. */
std::expected<AdapterHandle, std::string> request_adapter(const GpuDevice& gpu, bool fallback,
                                                          WGPUBackendType backend) {
  WGPURequestAdapterOptions options = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
  AdapterLuidChain software;

  options.compatibleSurface = gpu.surface.get();
  options.powerPreference = WGPUPowerPreference_HighPerformance;

  if (fallback && !select_software_adapter(options, software)) {
    return std::unexpected("this platform has no software GPU adapter");
  }

  if (backend != WGPUBackendType_Undefined) options.backendType = backend;

  AdapterRequest request;

  // A generic lambda converts to the C callback and keeps the user-data type out of our signatures.
  const WGPURequestAdapterCallbackInfo callback{
      .mode = WGPUCallbackMode_AllowProcessEvents,
      .callback =
          [](WGPURequestAdapterStatus status, WGPUAdapter adapter, WGPUStringView message,
             auto* user1, auto* /*user2*/) {
            // SAFETY: userdata1 is the AdapterRequest on the caller's stack, alive until done.
            auto* result = static_cast<AdapterRequest*>(user1);

            result->status = status;
            result->adapter.reset(adapter);
            result->message = to_string(message);
            result->done = true;
          },
      .userdata1 = &request,
  };

  wgpuInstanceRequestAdapter(gpu.instance.get(), &options, callback);

  if (!pump_events(gpu.instance.get(), request.done, kRequestTimeoutMs)) {
    return std::unexpected("timed out waiting for a GPU adapter");
  }

  if (request.status != WGPURequestAdapterStatus_Success || !request.adapter) {
    return std::unexpected("no GPU adapter: " + request.message);
  }

  return std::move(request.adapter);
}

bool warp_requested() {
  const char* value = std::getenv("SCX_GPU_ADAPTER");

  return value != nullptr && std::strcmp(value, "warp") == 0;
}

std::expected<void, std::string> choose_adapter(GpuDevice& gpu, WGPUBackendType backend) {
  std::string failure;

  if (!warp_requested()) {
    auto hardware = request_adapter(gpu, false, backend);

    if (hardware) {
      gpu.adapter = std::move(*hardware);

      return {};
    }

    failure = hardware.error();
  }

  auto software = request_adapter(gpu, true, backend);

  if (!software)
    return std::unexpected(failure.empty() ? software.error() : failure + "; " + software.error());
  gpu.adapter = std::move(*software);

  return {};
}

std::expected<void, std::string> request_device(GpuDevice& gpu, bool fxc) {
  // Dawn's use_dxc toggle picks the D3D12 HLSL compiler. Off, it compiles with d3dcompiler_47.dll,
  // so dxcompiler.dll and dxil.dll need not be installed next to the program (d3dcompiler_47.dll
  // must be, because Dawn does not search System32 for it).
  static constexpr const char* kDisabled[] = {"use_dxc"};
  WGPUDawnTogglesDescriptor toggles = WGPU_DAWN_TOGGLES_DESCRIPTOR_INIT;

  toggles.disabledToggleCount = fxc ? 1 : 0;
  toggles.disabledToggles = kDisabled;

  const WGPUDeviceDescriptor descriptor{
      .nextInChain = &toggles.chain,
      .label = view_of("scx device"),
      .deviceLostCallbackInfo =
          {
              .mode = WGPUCallbackMode_AllowSpontaneous,
              .callback =
                  [](WGPUDevice const* /*device*/, WGPUDeviceLostReason reason,
                     WGPUStringView message, auto* user1, auto* /*user2*/) {
                    if (reason == WGPUDeviceLostReason_Destroyed ||
                        reason == WGPUDeviceLostReason_CallbackCancelled) {
                      return;
                    }

                    // SAFETY: userdata1 is the ErrorLog owned by the GpuDevice, which outlives it.
                    static_cast<ErrorLog*>(user1)->record("device lost: " + to_string(message));
                  },
              .userdata1 = gpu.errors.get(),
          },
      .uncapturedErrorCallbackInfo =
          {
              .callback =
                  [](WGPUDevice const* /*device*/, WGPUErrorType /*type*/, WGPUStringView message,
                     auto* user1, auto* /*user2*/) {
                    // SAFETY: userdata1 is the ErrorLog owned by the GpuDevice, which outlives it.
                    static_cast<ErrorLog*>(user1)->record(to_string(message));
                  },
              .userdata1 = gpu.errors.get(),
          },
  };

  DeviceRequest request;

  const WGPURequestDeviceCallbackInfo callback{
      .mode = WGPUCallbackMode_AllowProcessEvents,
      .callback =
          [](WGPURequestDeviceStatus status, WGPUDevice device, WGPUStringView message, auto* user1,
             auto* /*user2*/) {
            // SAFETY: userdata1 is the DeviceRequest on the caller's stack, alive until done.
            auto* result = static_cast<DeviceRequest*>(user1);

            result->status = status;
            result->device.reset(device);
            result->message = to_string(message);
            result->done = true;
          },
      .userdata1 = &request,
  };

  wgpuAdapterRequestDevice(gpu.adapter.get(), &descriptor, callback);

  if (!pump_events(gpu.instance.get(), request.done, kRequestTimeoutMs)) {
    return std::unexpected("timed out waiting for a GPU device");
  }

  if (request.status != WGPURequestDeviceStatus_Success || !request.device) {
    return std::unexpected("cannot create a GPU device: " + request.message);
  }

  gpu.device = std::move(request.device);
  gpu.queue.reset(wgpuDeviceGetQueue(gpu.device.get()));

  return {};
}

/** Only 8-bit UNORM targets: colors are blended in sRGB-encoded space (see scx/core/color.h). */
std::expected<void, std::string> choose_surface_format(GpuDevice& gpu) {
  WGPUSurfaceCapabilities caps = WGPU_SURFACE_CAPABILITIES_INIT;

  if (wgpuSurfaceGetCapabilities(gpu.surface.get(), gpu.adapter.get(), &caps) !=
      WGPUStatus_Success) {
    return std::unexpected("the surface reports no capabilities");
  }

  const std::vector<WGPUTextureFormat> formats(caps.formats, caps.formats + caps.formatCount);

  const std::vector<WGPUCompositeAlphaMode> alphas(caps.alphaModes,
                                                   caps.alphaModes + caps.alphaModeCount);

  wgpuSurfaceCapabilitiesFreeMembers(caps);
  bool found = false;

  for (const WGPUTextureFormat wanted :
       {WGPUTextureFormat_BGRA8Unorm, WGPUTextureFormat_RGBA8Unorm}) {
    if (!found && std::ranges::find(formats, wanted) != formats.end()) {
      gpu.format = wanted;
      found = true;
    }
  }

  if (!found) return std::unexpected("the surface offers no BGRA8Unorm or RGBA8Unorm format");
  gpu.alpha_mode = std::ranges::find(alphas, WGPUCompositeAlphaMode_Opaque) != alphas.end()
                       ? WGPUCompositeAlphaMode_Opaque
                       : WGPUCompositeAlphaMode_Auto;

  return {};
}

}  // namespace

void ErrorLog::record(const std::string& message) {
  const std::scoped_lock lock(mutex_);

  if (first_.empty()) first_ = message;
}

std::string ErrorLog::first() const {
  const std::scoped_lock lock(mutex_);

  return first_;
}

std::string to_string(WGPUStringView text) {
  if (text.data == nullptr) return {};

  return text.length == WGPU_STRLEN ? std::string(text.data) : std::string(text.data, text.length);
}

bool pump_events(WGPUInstance instance, const bool& done, int timeout_ms) {
  const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);

  while (!done) {
    wgpuInstanceProcessEvents(instance);

    if (done) break;

    if (std::chrono::steady_clock::now() > deadline) return false;
    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }

  return true;
}

void configure_surface(const GpuDevice& gpu, PixelSize size) {
  if (!gpu.surface) return;

  if (size.width == 0 || size.height == 0) {
    wgpuSurfaceUnconfigure(gpu.surface.get());

    return;
  }

  WGPUSurfaceConfiguration config = WGPU_SURFACE_CONFIGURATION_INIT;

  config.device = gpu.device.get();
  config.format = gpu.format;
  // CopySrc lets the capture path read the presented frame itself.
  config.usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc;
  config.width = size.width;
  config.height = size.height;
  config.alphaMode = gpu.alpha_mode;
  config.presentMode = WGPUPresentMode_Fifo;
  wgpuSurfaceConfigure(gpu.surface.get(), &config);
}

std::expected<GpuDevice, std::string> create_device(const platform::NativeHandle* window,
                                                    GpuOptions options) {
  GpuDevice gpu;
  const auto backend = backend_type(options.backend);

  if (!backend) return std::unexpected(backend.error());
  const WGPUInstanceDescriptor descriptor = WGPU_INSTANCE_DESCRIPTOR_INIT;

  gpu.instance.reset(wgpuCreateInstance(&descriptor));

  if (!gpu.instance) return std::unexpected("wgpuCreateInstance failed");

  if (window != nullptr) {
    gpu.surface = create_native_surface(gpu.instance.get(), *window);

    if (!gpu.surface) return std::unexpected("cannot create a surface for the window");
  }

  if (auto chosen = choose_adapter(gpu, *backend); !chosen) return std::unexpected(chosen.error());
  gpu.info = read_adapter_info(gpu.adapter.get());

  if (auto made = request_device(gpu, fxc_requested(options.compiler)); !made)
    return std::unexpected(made.error());

  if (!gpu.surface) return gpu;

  if (auto format = choose_surface_format(gpu); !format) return std::unexpected(format.error());

  return gpu;
}

}  // namespace scx::gpu
