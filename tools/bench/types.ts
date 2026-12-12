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
};

export type RunnerConfig = {
  readonly mode: "steady" | "launch" | "probe";
  readonly exe: string;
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
  readonly idleCpuMsPerSecond: MetricValue;
  readonly idlePresents: MetricValue;
  readonly binary: { readonly files: readonly FileEntry[]; readonly shippedBytes: number; readonly note: string };
  readonly presentMon: PresentMonStatus;
  readonly guards: readonly string[];
  readonly warnings: readonly string[];
};
