export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export type BenchOptions = {
  readonly label: string;
  readonly exe: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly runs: number;
  readonly launchRuns: number;
  readonly settleSeconds: number;
  readonly idleSeconds: number;
  readonly profile: string;
  readonly expectLogical: string;
  readonly ship: readonly string[];
  readonly allowDebug: boolean;
  readonly skipPresentMon: boolean;
  readonly quietMaxPercent: number;
  readonly outDir: string;
  readonly probeEnv: Readonly<Record<string, string>>;
  readonly adapterNote: string;
  readonly projectCommit: string;
  readonly projectName: string;
  readonly pixelRuns: number;
  readonly pixel: PixelSettings | null;
  /** macOS: points between the window's top edge and its client area (0 for a window with no title bar). */
  readonly titleBar: number;
};

/** Colors are 0xRRGGBB. The region is in points relative to the window's client centre: left, top, right, bottom. */
export type PixelSettings = { readonly bg: number; readonly text: number; readonly region: readonly [number, number, number, number] };

export type RunnerConfig = {
  readonly mode: "steady" | "launch" | "probe" | "pixels";
  readonly pixelBg: number;
  readonly pixelText: number;
  readonly pixelRegion: readonly [number, number, number, number];
  readonly exe: string;
  readonly titleBar: number;
  readonly args: readonly string[];
  readonly argumentString: string;
  readonly env: Readonly<Record<string, string>>;
  readonly unsetEnv: readonly string[];
  readonly settleSeconds: number;
  readonly idleSeconds: number;
  readonly seconds: number;
  readonly quietMaxPercent: number;
  readonly quietWaitSeconds: number;
};

export type MemoryReading = {
  readonly wsPrivateBytes: number;
  readonly peakWorkingSetBytes: number;
  readonly privateBytes: number;
  readonly threads: number;
  readonly handles: number;
  readonly gpuDedicatedBytes: number | null;
  readonly gpuSharedBytes: number | null;
  readonly gpuCounters: readonly string[];
};

export type ModuleInfo = { readonly path: string; readonly bytes: number };

/** One line per visible top-level window: `clientW|clientH|windowW|windowH|dpi|hwnd|title`. */
export type SteadyResult = {
  readonly mode: "steady";
  readonly exited: boolean;
  readonly exitCode?: number;
  readonly pid?: number;
  readonly t0Qpc?: number;
  readonly qpcFrequency?: number;
  readonly systemCpuBeforePercent?: number | null;
  readonly first?: MemoryReading;
  readonly last?: MemoryReading;
  readonly windows?: readonly string[];
  readonly modules?: readonly ModuleInfo[];
  readonly children?: readonly string[];
  readonly idle?: { readonly cpuMs: number; readonly userMs: number; readonly qpcStart: number; readonly qpcEnd: number };
};

export type LaunchResult = {
  readonly mode: "launch";
  readonly pid: number;
  readonly t0Qpc: number;
  readonly qpcFrequency: number;
  readonly exited: boolean;
};

export type PixelSample = {
  readonly hitQpc: number;
  readonly firstVisibleQpc: number;
  readonly samples: number;
  readonly occluded: number;
  /** Samples that saw the app's window with a label region that was neither background nor label: a white or black flash. */
  readonly flash: number;
  readonly gapMedianMs: number;
  readonly gapMaxMs: number;
  readonly clientW: number;
  readonly clientH: number;
  readonly dpi: number;
  readonly lastMatched: number;
  readonly lastBgOk: boolean;
};

export type PixelResult = {
  readonly mode: "pixels";
  readonly pid: number;
  readonly t0Qpc: number;
  readonly qpcFrequency: number;
  readonly exited: boolean;
  readonly sample: PixelSample;
};

export type ProbeResult = { readonly mode: "probe"; readonly pid: number; readonly output: string };

export type MachineInfo = {
  readonly os: string;
  readonly cpu: string;
  readonly memoryGb: number;
  readonly powerPlan: string;
  readonly gpus: readonly { readonly name: string; readonly driver: string; readonly mode: string }[];
};

export type GuardReport = { readonly guards: string[]; readonly warnings: string[]; readonly size: string; readonly dpi: number };

export type Summary = { readonly n: number; readonly median: number; readonly min: number; readonly max: number; readonly p90: number };

export type PresentSample = { readonly qpc: number; readonly screenQpc: number | null };

export type PresentMonStatus =
  | { readonly available: true; readonly path: string; readonly version: string; readonly sha256: string }
  | { readonly available: false; readonly reason: string };

export type MetricValue = { readonly summary: Summary | null; readonly values: readonly number[]; readonly note: string };

export type FileEntry = { readonly path: string; readonly bytes: number; readonly role: string };

export type ResultSet = {
  readonly schema: 1;
  readonly platform?: string;
  readonly label: string;
  readonly createdAt: string;
  readonly project: { readonly name: string; readonly commit: string; readonly profile: string };
  readonly machine: MachineInfo;
  readonly command: { readonly exe: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>> };
  readonly settings: { readonly runs: number; readonly launchRuns: number; readonly settleSeconds: number; readonly idleSeconds: number };
  readonly adapterNote: string;
  readonly window: { readonly lines: readonly string[]; readonly logicalClient: string; readonly dpi: number; readonly expected: string };
  readonly memoryPrivateWorkingSetMb: MetricValue;
  readonly memoryPrivateBytesMb: MetricValue;
  readonly gpuDedicatedMb: MetricValue;
  readonly memoryGrowthMb: MetricValue;
  readonly launchMs: MetricValue;
  readonly launchFirstPresentCallMs: MetricValue;
  readonly launchColdMs: number | null;
  readonly peakWorkingSetMb: MetricValue;
  readonly launchPixelMs: MetricValue;
  readonly launchPixelColdMs: number | null;
  readonly pixelResolutionMs: { readonly gapMedian: number; readonly gapMax: number } | null;
  readonly idleCpuMsPerSecond: MetricValue;
  readonly idlePresents: MetricValue;
  readonly binary: { readonly files: readonly FileEntry[]; readonly shippedBytes: number; readonly note: string };
  readonly presentMon: PresentMonStatus;
  readonly guards: readonly string[];
  readonly warnings: readonly string[];
};
