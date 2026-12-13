#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace scx::gpu {

struct Pinned {
  float x = 0;
  float y = 0;
};

static_assert(sizeof(Pinned) == 8);

struct Pinned2 {
  std::uint32_t a = 0;
  std::uint8_t b = 0;
};

static_assert(sizeof(scx::gpu::Pinned2) == 8, "padded to four");

struct Unpinned {
  float x = 0;
  Pinned inner;
  bool flag = false;
  static constexpr int kCount = 3;
  int size() const { return 1; }
};

struct WrongName {
  std::int64_t nanoseconds = 0;
};

static_assert(sizeof(WrongNameOther) == 8);

struct HoldsString {
  std::string name;
  std::uint32_t id = 0;
};

struct HoldsVector {
  std::vector<float> values;
};

struct HoldsPointer {
  const char* text = nullptr;
};

struct HoldsReference {
  int& value;
};

struct HoldsSize {
  std::size_t count = 0;
};

struct HoldsLong {
  long count = 0;
};

struct Outer {
  struct InnerUnpinned {
    float value = 0;
  };

  std::uint32_t id = 0;
};

class AClass {
  float value = 0;
};

struct Forward;

}  // namespace scx::gpu
