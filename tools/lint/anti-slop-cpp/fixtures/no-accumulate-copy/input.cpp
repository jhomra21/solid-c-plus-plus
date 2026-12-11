int sums(Range& v) {
  int a = std::accumulate(v.begin(), v.end(), 0);
  double b = std::accumulate(v.begin(), v.end(), 0.0, mul);
  auto c = std::accumulate(v.begin(), v.end(), std::string{});
  auto d = std::accumulate(v.begin(), v.end(), std::string(), join);
  auto e = std::accumulate(v.begin(), v.end(), std::vector<int>{}, push);
  auto f = std::accumulate(v.begin(), v.end(), std::map<int, int>{}, merge);
  auto g = std::accumulate(v.begin(), v.end(), "prefix");
  auto h = std::reduce(v.begin(), v.end(), std::string{});
  auto i = std::reduce(std::execution::par, v.begin(), v.end(), std::vector<int>{});
  auto j = std::accumulate(v.begin(), v.end(), (std::string{}), join);
  auto k = std::accumulate(v.begin(), v.end(), std::unordered_map<int, int>{});
  auto l = std::accumulate(v.begin(), v.end(), seed);
  auto m = std::accumulate(v.begin(), v.end(), Custom{});
  auto n = std::reduce(v.begin(), v.end(), 0);
  auto o = accumulate_like(v.begin(), v.end(), std::string{});
  auto p = std::reduce(std::execution::par, v.begin(), v.end(), 0);
  return a + b;
}
