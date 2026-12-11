#include "a.h"
#include "b.h"

using a::b;
using a::c;

void proto(int);
void proto(double);

int global_a = 1;
int global_b = 2;

namespace ns {
int inner() {
  int x = 1;
  int y = 2;

  if (x) {
    y = 3;
  }

  x = 4;

  // explain the loop
  for (int i = 0; i < 2; ++i) {
    y += i;
  }

  return x + y;
}

void next_fn() {}
}  // namespace ns

int later() {
  int t = 1;  // trailing

  return t;
}

int same_line() {
  int x = 0;
  x = 1;

  return x;
}

int docs() {
  int d1 = 1;
  int d1b = 2;
  // doc for d2
  int d2 = 3;
  auto sq = [](int x) { return x * x; };
  int d3 = 4;
  auto sq2 = [](int x) { return x; };

  // doc for d5
  int d5 = 6;

  return d1 + d1b + d2 + d3 + d5 + sq(1) + sq2(1);
}

int mixed() {
  int n = 0;

  auto f = [&](int x) {
    n += x;
    n -= 1;
  };

  n = f(1);
  n = f(2);

  struct Point {
    int x;
  };

  Point p{1};

  enum class Color { Red };

  Color c = Color::Red;

  switch (n) {
    case 0:
      n = 1;
      break;
    default:
      break;
  }

  try {
    n = 2;
  } catch (...) {
    n = 3;
  }

  while (n > 0) {
    --n;
  }

  do {
    ++n;
  } while (n < 2);

  (void)p;
  (void)c;

  return n;
}
