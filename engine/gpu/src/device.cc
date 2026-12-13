#include "device.h"

#include <dawn/dawn_version.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <format>
#include <mutex>
#include <string_view>
#include <thread>
#include <vector>

#include "adapter.h"
#include "scx/core/startup_trace.h"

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
    info.driver = to_string(raw.description);
    info.vendor_id = raw.vendorID;
    info.device_id = raw.deviceID;
  }

  wgpuAdapterInfoFreeMembers(raw);

  return info;
}

std::string_view environment(const char* name) {
  const char* value = std::getenv(name);

  return value == nullptr ? std::string_view() : std::string_view(value);
}

/** Direct3D 11 on Windows (D-41: half the memory of D3D12 and a faster launch); Dawn picks on
 * macOS. */
#ifdef _WIN32
constexpr WGPUBackendType kDefaultBackend = WGPUBackendType_D3D11;
#else
constexpr WGPUBackendType kDefaultBackend = WGPUBackendType_Undefined;
#endif

std::expected<WGPUBackendType, std::string> backend_type(Backend backend) {
  if (backend == Backend::kDefault) {
    const std::string_view named = environment("SCX_GPU_BACKEND");

    if (named.empty()) return kDefaultBackend;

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
                                                          WGPUBackendType backend,
                                                          bool name_the_gpu) {
  WGPURequestAdapterOptions options = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
  AdapterLuidChain software;

  options.powerPreference = WGPUPowerPreference_HighPerformance;

  if (fallback && !select_software_adapter(options, software)) {
    return std::unexpected("this platform has no software GPU adapter");
  }

  // Naming the GPU by LUID spares Dawn from loading every installed GPU driver to pick one.
  if (!fallback && name_the_gpu) select_hardware_adapter(options, software);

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

/** SCX_GPU_ADAPTER=none: a test hook that makes every adapter request fail, as a machine with no
 * GPU would. */
bool no_adapter_requested() {
  const char* value = std::getenv("SCX_GPU_ADAPTER");

  return value != nullptr && std::strcmp(value, "none") == 0;
}

std::expected<void, std::string> choose_adapter(GpuDevice& gpu, WGPUBackendType backend) {
  std::string failure;

  if (no_adapter_requested()) return std::unexpected("no GPU adapter: SCX_GPU_ADAPTER=none");

  if (!warp_requested()) {
    // The first try names the OS's preferred GPU; if that fails, Dawn enumerates every GPU.
    // SCX_GPU_ENUMERATE=1 skips the first try, to measure what it saves.
    for (const bool name_the_gpu : {environment("SCX_GPU_ENUMERATE") != "1", false}) {
      auto hardware = request_adapter(gpu, false, backend, name_the_gpu);

      if (hardware) {
        gpu.adapter = std::move(*hardware);

        return {};
      }

      failure = hardware.error();
    }
  }

  auto software = request_adapter(gpu, true, backend, false);

  if (!software)
    return std::unexpected(failure.empty() ? software.error() : failure + "; " + software.error());
  gpu.adapter = std::move(*software);

  return {};
}

/** Everything that makes a compiled shader valid: it names the cache directory. */
std::string cache_key_material(const GpuDevice& gpu, bool fxc) {
  return std::format(
      "scx shader cache 1\ndawn {} ({:#x})\nbackend {}\ncompiler {}\nvendor {:#x} device {:#x}\n"
      "adapter {}\ndriver {}\n",
      SCX_DAWN_PIN, DAWN_VERSION, gpu.info.backend, fxc ? "fxc" : "dxc", gpu.info.vendor_id,
      gpu.info.device_id, gpu.info.description, gpu.info.driver);
}

/**
 * Whether the renderer should write per-frame data into mapped buffers (frame_slots.h): on Metal
 * only, where a wgpuQueueWriteBuffer per frame costs a blit and about 72 MB of driver memory.
 * SCX_MAPPED_UPLOAD=off turns it off, to measure with and without.
 */
bool wants_mappable_instances(const GpuDevice& gpu) {
  if (gpu.info.backend != "Metal" || environment("SCX_MAPPED_UPLOAD") == "off") return false;

  return wgpuAdapterHasFeature(gpu.adapter.get(), WGPUFeatureName_BufferMapExtendedUsages) != 0U;
}

std::expected<void, std::string> request_device(GpuDevice& gpu, bool fxc) {
  gpu.cache = ShaderCache::open(cache_key_material(gpu, fxc));

  WGPUDawnCacheDeviceDescriptor cache = WGPU_DAWN_CACHE_DEVICE_DESCRIPTOR_INIT;
  const std::string isolation = gpu.cache ? gpu.cache->directory_name() : std::string();

  if (gpu.cache) {
    cache.isolationKey = {.data = isolation.data(), .length = isolation.size()};
    cache.dawnLoadCacheDataCallbackInfo = {
        .callback = [](std::size_t key_size, const std::uint8_t* key, std::size_t value_size,
                       std::uint8_t* value, auto* user1, auto* /*user2*/) -> std::size_t {
          // SAFETY: userdata1 is the ShaderCache owned by the GpuDevice, which outlives the device.
          return static_cast<ShaderCache*>(user1)->load({key, key_size}, {value, value_size});
        },
        .userdata1 = gpu.cache.get(),
    };
    cache.dawnStoreCacheDataCallbackInfo = {
        .callback =
            [](std::size_t key_size, const std::uint8_t* key, std::size_t value_size,
               const std::uint8_t* value, auto* user1, auto* /*user2*/) {
              // SAFETY: userdata1 is the ShaderCache owned by the GpuDevice, which outlives it.
              static_cast<ShaderCache*>(user1)->store({key, key_size}, {value, value_size});
            },
        .userdata1 = gpu.cache.get(),
    };
  }

  // Dawn's use_dxc toggle picks the D3D12 HLSL compiler. Off, it compiles with d3dcompiler_47.dll,
  // so dxcompiler.dll and dxil.dll need not be installed next to the program (d3dcompiler_47.dll
  // must be, because Dawn does not search System32 for it).
  static constexpr const char* kDisabled[] = {"use_dxc"};
  WGPUDawnTogglesDescriptor toggles = WGPU_DAWN_TOGGLES_DESCRIPTOR_INIT;

  toggles.disabledToggleCount = fxc ? 1 : 0;
  toggles.disabledToggles = kDisabled;

  if (gpu.cache) toggles.chain.next = &cache.chain;

  const bool mappable = wants_mappable_instances(gpu);

  static constexpr std::array<WGPUFeatureName, 1> kMappableFeature{
      WGPUFeatureName_BufferMapExtendedUsages,
  };

  const WGPUDeviceDescriptor descriptor{
      .nextInChain = &toggles.chain,
      .label = view_of("scx device"),
      .requiredFeatureCount = mappable ? kMappableFeature.size() : 0,
      .requiredFeatures = mappable ? kMappableFeature.data() : nullptr,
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
                    auto* errors = static_cast<ErrorLog*>(user1);

                    errors->record("device lost: " + to_string(message));
                    errors->mark_lost(to_string(message));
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
  gpu.mappable_instances = mappable;
  gpu.queue.reset(wgpuDeviceGetQueue(gpu.device.get()));

  return {};
}

}  // namespace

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

void present_frame(const GpuDevice& gpu) {
  if (gpu.surface) wgpuSurfacePresent(gpu.surface.get());
}

namespace {

InstanceHandle make_instance() {
#ifdef __APPLE__
  // BufferMapExtendedUsages is an unsafe feature: Dawn offers it only to an instance that allows
  // unsafe APIs. request_device asks for it on Metal and nothing else uses an unsafe API.
  static constexpr const char* kUnsafeApis[] = {"allow_unsafe_apis"};
  WGPUDawnTogglesDescriptor toggles = WGPU_DAWN_TOGGLES_DESCRIPTOR_INIT;
  WGPUInstanceDescriptor descriptor = WGPU_INSTANCE_DESCRIPTOR_INIT;

  toggles.enabledToggleCount = 1;
  toggles.enabledToggles = kUnsafeApis;
  descriptor.nextInChain = &toggles.chain;
#else
  const WGPUInstanceDescriptor descriptor = WGPU_INSTANCE_DESCRIPTOR_INIT;
#endif

  return InstanceHandle(wgpuCreateInstance(&descriptor));
}

}  // namespace

std::expected<GpuDevice, std::string> create_device(GpuOptions options) {
  GpuDevice gpu;
  const auto backend = backend_type(options.backend);

  if (!backend) return std::unexpected(backend.error());
  gpu.surface_copy_src = options.capture;
  gpu.instance = make_instance();

  if (!gpu.instance) return std::unexpected("wgpuCreateInstance failed");
  startup::mark("gpu_instance");

  if (auto chosen = choose_adapter(gpu, *backend); !chosen) return std::unexpected(chosen.error());
  gpu.info = read_adapter_info(gpu.adapter.get());
  startup::mark("gpu_adapter");
  startup::tag("adapter", gpu.info.description);
  startup::tag("backend", gpu.info.backend);

  if (auto made = request_device(gpu, fxc_requested(options.compiler)); !made)
    return std::unexpected(made.error());
  startup::mark("gpu_device");

  return gpu;
}

}  // namespace scx::gpu
