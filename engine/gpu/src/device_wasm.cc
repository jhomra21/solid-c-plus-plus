#include "device.h"
#include "scx/core/startup_trace.h"

namespace scx::gpu {

namespace {

AdapterInfo read_device_info(WGPUDevice device) {
  WGPUAdapterInfo raw{
      .backendType = WGPUBackendType_Undefined,
      .adapterType = WGPUAdapterType_Unknown,
  };

  AdapterInfo info;

  if (wgpuDeviceGetAdapterInfo(device, &raw) == WGPUStatus_Success) {
    info.description = to_string(raw.device);

    if (info.description.empty()) info.description = to_string(raw.description);
    info.backend = "WebGPU";
    info.kind = raw.adapterType == WGPUAdapterType_CPU ? "software" : "unknown";
    info.driver = to_string(raw.description);
    info.vendor_id = raw.vendorID;
    info.device_id = raw.deviceID;
  }

  wgpuAdapterInfoFreeMembers(raw);

  return info;
}

}  // namespace

bool pump_events(WGPUInstance /*instance*/, const bool& done, int /*timeout_ms*/) { return done; }

void present_frame(const GpuDevice& /*gpu*/) {}

/**
 * The page creates the adapter and the device (the browser makes both asynchronously) and hands
 * the device over as Module.preinitializedWebGPUDevice before the module starts. Errors Dawn
 * would log come from the browser's own device events, which the page listens to.
 */
std::expected<GpuDevice, std::string> create_device(GpuOptions /*options*/) {
  GpuDevice gpu;
  const WGPUInstanceDescriptor descriptor = WGPU_INSTANCE_DESCRIPTOR_INIT;

  gpu.instance.reset(wgpuCreateInstance(&descriptor));

  if (!gpu.instance) return std::unexpected("wgpuCreateInstance failed");
  gpu.device.reset(emscripten_webgpu_get_device());

  if (!gpu.device) return std::unexpected("the page did not hand over a WebGPU device");
  gpu.queue.reset(wgpuDeviceGetQueue(gpu.device.get()));
  gpu.info = read_device_info(gpu.device.get());
  startup::tag("adapter", gpu.info.description);

  return gpu;
}

}  // namespace scx::gpu
