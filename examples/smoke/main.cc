#include <iostream>

#include "scx/core/version.h"

int main() {
  try {
    std::cout << "scx " << scx::version() << '\n';

    return std::cout.good() ? 0 : 1;
  } catch (...) {
    return 1;
  }
}
