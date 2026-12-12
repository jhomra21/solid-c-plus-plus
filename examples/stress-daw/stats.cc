#include "stats.h"

#include <algorithm>
#include <cmath>
#include <format>
#include <numeric>

#include "scx/core/nth.h"

namespace scx::stress_daw {

namespace {

double nearest_rank(const std::vector<double>& sorted, double fraction) {
  const auto rank =
      static_cast<std::size_t>(std::ceil(fraction * static_cast<double>(sorted.size())));

  return nth(sorted, std::clamp<std::size_t>(rank, 1, sorted.size()) - 1);
}

}  // namespace

Summary summarize(std::vector<double> values) {
  if (values.empty()) return {};
  std::ranges::sort(values);

  return {
      .count = values.size(),
      .p50 = nearest_rank(values, 0.50),
      .p95 = nearest_rank(values, 0.95),
      .p99 = nearest_rank(values, 0.99),
      .max = values.back(),
      .mean =
          std::accumulate(values.begin(), values.end(), 0.0) / static_cast<double>(values.size()),
  };
}

std::string to_json(const Summary& summary) {
  return std::format(
      R"({{"count":{},"p50":{:.4f},"p95":{:.4f},"p99":{:.4f},"max":{:.4f},"mean":{:.4f}}})",
      summary.count, summary.p50, summary.p95, summary.p99, summary.max, summary.mean);
}

}  // namespace scx::stress_daw
