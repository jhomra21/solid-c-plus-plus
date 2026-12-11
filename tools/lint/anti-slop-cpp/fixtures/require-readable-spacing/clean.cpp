#ifndef CLEAN_H
#define CLEAN_H

#include "a.h"
#include "b.h"
#include "c.h"
#include "d.h"

using a::b;
using a::c;
using namespace d;

void proto1(int);
void proto2(int);
void proto3(double);

namespace ns {

void proto_in_ns(int);
void proto_in_ns(double);

int add(int a, int b) {
  int x = a;
  int y = b;
  int z = x + y;

  // a leading comment starts a new group
  int w = z;
  int v = w;  // trailing comments stay with their line

  return w + v;
}

}  // namespace ns

int control(int a) {
  int total = 0;

  for (int i = 0; i < a; ++i) {
    total += i;
  }

  if (total > 3) {
    total = 3;
  }

  switch (total) {
    case 0: {
      int inner = 1;
      total += inner;

      break;
    }

    default:
      break;
  }

  try {
    total = 1;
  } catch (...) {
    total = 2;
  }

  auto lambda = [&](int x) {
    total += x;
    total -= 1;
  };

  lambda(1);

  return total;
}

int first_statements(int a) {
  if (a) {
    return 1;
  }

  return 2;
}

int comments(int a) {
  int x = a;  // trailing comment stays with x

  // explain the loop
  for (int i = 0; i < 2; ++i) {
    x += i;
  }

  /* block comment */
  return x;
}

void local_types() {
  struct Point {
    int x;
    int y;
  };

  Point p{1, 2};

  enum class Color { Red, Green };

  Color c = Color::Red;
  (void)p;
  (void)c;
}

template <typename T>
class Box {
 public:
  Box() = default;
  int get() const { return value_; }
  void set(int v) { value_ = v; }

 private:
  T value_;
};

#if defined(_WIN32)
int platform() { return 1; }
#else
int platform() { return 2; }
#endif

#endif  // CLEAN_H
