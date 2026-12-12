import { round } from "./stats.ts";

import type { MetricValue, ResultSet } from "./types.ts";

const MB = 1024 * 1024;

export function megabytes(bytes: number): number {
  return bytes / MB;
}

function cell(metric: MetricValue, digits: number): string {
  const summary = metric.summary;

  if (summary === null) return `unknown (${metric.note})`;

  return `${round(summary.median, digits)} (${round(summary.min, digits)}–${round(summary.max, digits)}) n=${summary.n}`;
}

function launchCell(result: ResultSet): string {
  const warm = result.launchMs.summary;
  const cold = result.launchColdMs === null ? "" : `; cold first run ${round(result.launchColdMs, 1)}`;

  if (warm === null) return `unknown (${result.launchMs.note})${cold}`;

  return `${round(warm.median, 1)} (p90 ${round(warm.p90, 1)}, ${round(warm.min, 1)}–${round(warm.max, 1)}) warm n=${warm.n}${cold}`;
}

function pixelCell(result: ResultSet): string {
  const warm = result.launchPixelMs.summary;
  const gap = result.pixelResolutionMs;

  const resolution =
    gap === null
      ? ""
      : gap.gapMedian < 0
        ? "; sampler gap n/a (the first sample that saw the window already matched; one capture took about 12 ms in the scx runs), plus up to one display refresh"
        : `; sampler gap median ${gap.gapMedian} ms, max ${gap.gapMax} ms, plus up to one display refresh`;

  const cold = result.launchPixelColdMs === null ? "" : `; cold first run ${round(result.launchPixelColdMs, 1)}`;

  if (warm === null) return `unknown (${result.launchPixelMs.note})${cold}`;

  return `${round(warm.median, 1)} (p90 ${round(warm.p90, 1)}, ${round(warm.min, 1)}–${round(warm.max, 1)}) warm n=${warm.n}${cold}${resolution}`;
}

export type Row = readonly [metric: string, value: string];

/** One row per metric: median, then the range in brackets. Shared by the single-run report and the comparison. */
export function metricRows(result: ResultSet): Row[] {
  const mac = result.platform === "darwin";

  return [
    [mac ? `Memory footprint (phys_footprint), MB, read ${result.settings.settleSeconds} s after start` : `Private working set, MB, read ${result.settings.settleSeconds} s after start`, cell(result.memoryPrivateWorkingSetMb, 1)],
    [mac ? "Resident-equivalent (same value on macOS)" : "Private bytes, MB", cell(result.memoryPrivateBytesMb, 1)],
    [mac ? "Peak footprint since start, MB (ri_lifetime_max_phys_footprint)" : "Peak working set since start, MB (includes shared pages)", cell(result.peakWorkingSetMb, 1)],
    ["GPU dedicated memory of the process, MB", cell(result.gpuDedicatedMb, 1)],
    [`Working set change over the idle window, MB`, cell(result.memoryGrowthMb, 1)],
    ["Launch to label visible on screen, ms (pixel sampling; median, range)", pixelCell(result)],
    ["Launch to first frame on screen, ms (PresentMon display time)", launchCell(result)],
    ["Launch to first present call, ms (earlier bound)", cell(result.launchFirstPresentCallMs, 1)],
    [`Idle CPU, CPU-ms per second, ${result.settings.idleSeconds} s window`, cell(result.idleCpuMsPerSecond, 2)],
    ["Presents in the idle window", cell(result.idlePresents, 0)],
    ["Shipped binary size, MB", `${round(megabytes(result.binary.shippedBytes), 2)} (${result.binary.files.filter((file) => !file.role.includes("not counted")).length} files)`],
  ];
}

function table(rows: readonly (readonly string[])[], header: readonly string[]): string {
  const lines = [`| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`, ...rows.map((row) => `| ${row.join(" | ")} |`)];

  return lines.join("\n");
}

export function renderMarkdown(result: ResultSet): string {
  const files = result.binary.files.map((file) => [file.path, `${round(file.bytes / 1024, 1)} KiB`, file.role]);
  const gpus = result.machine.gpus.map((gpu) => `${gpu.name} ${gpu.driver}`).join("; ");

  return [
    `# ${result.label}`,
    "",
    `- Project: ${result.project.name} at ${result.project.commit}, profile ${result.project.profile}`,
    `- Machine: ${result.machine.cpu}, ${result.machine.memoryGb} GB, ${result.machine.os}; GPUs ${gpus}; power plan ${result.machine.powerPlan}`,
    `- Adapter used: ${result.adapterNote === "" ? "not read" : result.adapterNote}`,
    `- Window: ${result.window.logicalClient} points client at ${result.window.dpi} dpi (expected ${result.window.expected === "" ? "not set" : result.window.expected})`,
    `- Command: ${result.command.exe} ${result.command.args.join(" ")} env ${JSON.stringify(result.command.env)}`,
    `- Created: ${result.createdAt}`,
    `- PresentMon: ${result.presentMon.available ? `${result.presentMon.version} sha256 ${result.presentMon.sha256}` : result.presentMon.reason}`,
    "",
    table(metricRows(result), ["Metric", "Median (min–max)"]),
    "",
    "## Files",
    "",
    table(files, ["File", "Size", "Role"]),
    "",
    result.binary.note,
    "",
    "## Guards",
    "",
    ...result.guards.map((line) => `- PASS ${line}`),
    ...result.warnings.map((line) => `- ${line}`),
    "",
  ].join("\n");
}

const OCCLUDED = /^warning: pixel launch run \d+: (\d+) samples saw another window over the label$/u;

/** One line for the per-run "another window over the label" notes: the window is not yet composited, or not hit-testable, until its first frame. */
function foldPixelWarnings(warnings: readonly string[]): string[] {
  const counts = warnings.flatMap((line) => {
    const count = OCCLUDED.exec(line)?.[1];

    return count === undefined ? [] : [Number(count)];
  });

  const others = warnings.filter((line) => !OCCLUDED.test(line));

  if (counts.length === 0) return others;

  return [...others, `note: in ${counts.length} pixel launches the sampler skipped ${Math.min(...counts)} to ${Math.max(...counts)} samples because another window was at the label's position (the app's window is visible but not yet drawn); expected, see README P3`];
}

export function renderComparison(results: readonly ResultSet[]): string {
  const [first] = results;

  if (first === undefined) return "";
  const columns = results.map((result) => metricRows(result));
  const rows = first && metricRows(first).map(([metric], index) => [metric, ...columns.map((rows) => rows[index]?.[1] ?? "")]);
  const context = results.map((result) => `- **${result.label}**: ${result.project.name} ${result.project.commit} (${result.project.profile}), window ${result.window.logicalClient} points at ${result.window.dpi} dpi, adapter ${result.adapterNote === "" ? "not read" : result.adapterNote}`);
  const warned = results.flatMap((result) => foldPixelWarnings(result.warnings).map((line) => `- ${result.label}: ${line}`));

  return [`# Comparison`, "", ...context, "", table(rows, ["Metric", ...results.map((result) => result.label)]), "", ...(warned.length > 0 ? ["## Warnings", "", ...warned, ""] : [])].join("\n");
}
