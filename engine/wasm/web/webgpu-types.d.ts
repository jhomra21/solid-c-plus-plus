/**
 * The few WebGPU names the page uses. TypeScript's DOM library does not carry WebGPU, and the full type
 * package would be a dependency for six members.
 */
interface GPUAdapterInfo {
  readonly vendor: string;
  readonly architecture: string;
  readonly device: string;
  readonly description: string;
  readonly isFallbackAdapter?: boolean;
}

interface GPUDeviceLostInfo {
  readonly reason: string;
  readonly message: string;
}

interface GPUUncapturedErrorEvent extends Event {
  readonly error: { readonly message: string };
}

interface GPUDevice extends EventTarget {
  readonly lost: Promise<GPUDeviceLostInfo>;
  onuncapturederror: ((event: GPUUncapturedErrorEvent) => void) | null;
}

interface GPUAdapter {
  readonly info: GPUAdapterInfo;
  readonly isFallbackAdapter?: boolean;
  requestDevice(): Promise<GPUDevice>;
}

interface GPURequestAdapterOptions {
  readonly powerPreference?: "low-power" | "high-performance";
}

interface GPU {
  requestAdapter(options?: GPURequestAdapterOptions): Promise<GPUAdapter | null>;
  getPreferredCanvasFormat(): string;
}

interface Navigator {
  readonly gpu?: GPU;
}
