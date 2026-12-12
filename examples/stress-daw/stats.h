#pragma once

#include <cstddef>
#include <string>
#include <vector>

namespace scx::stress_daw {

/** Percentiles by nearest rank (the same rule as tools/bench/stats.ts), in the unit given. */
struct Summary {
  std::size_t count = 0;
  double p50 = 0;
  double p95 = 0;
  double p99 = 0;
  double max = 0;
  double mean = 0;
};

Summary summarize(std::vector<double> values);

/** {"count":N,"p50":..,"p95":..,"p99":..,"max":..,"mean":..}, numbers with four decimals. */
std::string to_json(const Summary& summary);

}  // namespace scx::stress_daw
