import type { DeviceInfo } from "./report-types.ts";

/**
 * Gets the WebGPU device the engine will draw with, and says whether it is a real GPU. The module cannot
 * do this itself: the browser creates adapters and devices asynchronously, and the engine's C++ is
 * synchronous, so the page waits for the device and hands it over (engine/gpu/src/device_wasm.cc).
 */

export type AcquiredDevice = {
  readonly device: GPUDevice;
  readonly info: DeviceInfo;
  /** The first uncaptured error or device loss the browser reported, or empty. */
  firstError(): string;
};

const SOFTWARE_NAMES = ["swiftshader", "llvmpipe", "softpipe", "microsoft basic render", "warp", "software"];

function looksLikeSoftware(info: GPUAdapterInfo): boolean {
  const text = `${info.vendor} ${info.architecture} ${info.device} ${info.description}`.toLowerCase();

  return SOFTWARE_NAMES.some((name) => text.includes(name));
}

export function describeAdapter(adapter: GPUAdapter): DeviceInfo {
  const info = adapter.info;
  const fallback = adapter.isFallbackAdapter === true || info.isFallbackAdapter === true;

  return {
    vendor: info.vendor,
    architecture: info.architecture,
    device: info.device,
    description: info.description,
    fallback,
    software: fallback || looksLikeSoftware(info),
  };
}

/** Throws a message that names the cause when the browser has no WebGPU or no adapter. */
export async function acquireDevice(): Promise<AcquiredDevice> {
  const gpu = navigator.gpu;

  if (gpu === undefined) throw new Error("this browser has no WebGPU (navigator.gpu is undefined); it needs a secure context (localhost or https) and WebGPU enabled");
  const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });

  if (adapter === null) throw new Error("navigator.gpu.requestAdapter() returned null: the browser found no usable GPU");
  const device = await adapter.requestDevice();

  let first = "";

  device.onuncapturederror = (event) => {
    if (first === "") first = `uncaptured error: ${event.error.message}`;
  };

  void device.lost.then((lost) => {
    if (first === "") first = `device lost (${lost.reason}): ${lost.message}`;
  });

  return { device, info: describeAdapter(adapter), firstError: () => first };
}
