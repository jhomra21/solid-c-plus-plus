int classify(int value) {
  if (value > 0) [[likely]] {
    return 1;
  }

  if (value < 0) [[unlikely]] {
    return -1;
  }

  // PERF: profile artifacts/profile/classify-2026-12-13.txt shows 99% positive inputs.
  if (value > 10) [[likely]] {
    return 2;
  }

  if (__builtin_expect(value == 3, 0)) {  // PERF: see the profile in artifacts/e2e/stress-daw/perf.json
    return 3;
  }

  // PERF: the author just thinks so
  if (value > 20) [[likely]] {
    return 4;
  }

  if (__builtin_expect(value == 5, 1)) {
    return 5;
  }

  if (value == 6) [[clang::unlikely]] {
    return 6;
  }

  // [[likely]] and __builtin_expect(x, 1) in a comment
  const char* s = "[[likely]] __builtin_expect";
  int likely = 1;
  int unlikely_count = 0;

  return likely + unlikely_count;
}
