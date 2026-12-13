#include <immintrin.h>
#include <xmmintrin.h>
#include <arm_neon.h>
#include <intrin.h>
#include <wasm_simd128.h>
#include "avx2intrin.h"
#include <cstdint>
#include <vector>
#include <bit>

// asm volatile("nop") and #include <immintrin.h> in a comment
const char* text = "asm volatile(\"nop\") __asm__";

extern "C" void renamed(int value) __asm__("_renamed_symbol");
extern "C" void renamed_too(int value) __asm("_other_symbol");

void inline_forms() {
  asm volatile("nop");
  asm("nop");
  __asm__ __volatile__("nop" ::: "memory");
  __asm { mov eax, 1 }
  _asm { nop }
}

asm("nop");

struct Holder {
  int assembly = 0;
  int basm = 0;
  void asm_free() {}
};
