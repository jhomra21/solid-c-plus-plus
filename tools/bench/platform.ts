import type { LaunchResult, MachineInfo, PixelResult, PresentMonStatus, PresentSample, ProbeResult, RunnerConfig, SteadyResult } from "./types.ts";

export type Captured<T> = { readonly run: T; readonly presents: readonly PresentSample[] };

/** What a backend must provide. Windows (win32/) and macOS (darwin/) implement it. */
export type Platform = {
  readonly name: string;
  /** Folders whose files ship with the operating system and so are not counted in a binary's size. */
  readonly systemRoots: readonly string[];
  machine(): Promise<MachineInfo>;
  steady(config: RunnerConfig): Promise<SteadyResult>;
  probe(config: RunnerConfig): Promise<ProbeResult>;
  /** Starts the app and samples the screen from outside until the label shows (README, P1 to P8). */
  pixelLaunch(config: RunnerConfig): Promise<PixelResult>;
  presentMon(): Promise<PresentMonStatus>;
  captureLaunch(path: string, config: RunnerConfig, csv: string): Promise<Captured<LaunchResult>>;
  capturePresents(path: string, config: RunnerConfig, csv: string): Promise<Captured<SteadyResult>>;
};

export async function loadPlatform(): Promise<Platform> {
  if (process.platform === "win32") return (await import("./win32/index.ts")).win32;

  if (process.platform === "darwin") return (await import("./darwin/index.ts")).darwin;

  throw new Error(`bench has no backend for ${process.platform}`);
}
