/** Percentiles by nearest rank, the same rule as examples/stress-daw/stats.cc, so the browser's numbers and the native ones are cut the same way. */

export type Summary = {
  readonly count: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
  readonly mean: number;
};

function nearestRank(sorted: readonly number[], fraction: number): number {
  const rank = Math.min(Math.max(Math.ceil(fraction * sorted.length), 1), sorted.length);

  return sorted[rank - 1] ?? 0;
}

export function summarize(values: readonly number[]): Summary {
  if (values.length === 0) return { count: 0, p50: 0, p95: 0, p99: 0, max: 0, mean: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const total = sorted.reduce((sum, value) => sum + value, 0);

  return {
    count: sorted.length,
    p50: nearestRank(sorted, 0.5),
    p95: nearestRank(sorted, 0.95),
    p99: nearestRank(sorted, 0.99),
    max: sorted.at(-1) ?? 0,
    mean: total / sorted.length,
  };
}
