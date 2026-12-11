#include "scx/tree/op_buffer.h"

#include "scx/core/nth.h"

namespace scx::tree {

OpBuffer::OpBuffer(std::size_t word_capacity, std::size_t string_capacity)
    : words_(word_capacity < kHeaderWords ? kHeaderWords : word_capacity, 0),
      strings_(string_capacity, 0) {
  reset();
}

void OpBuffer::reset() {
  nth(words_, kHeaderMagic) = kProtocolMagic;
  nth(words_, kHeaderVersion) = kProtocolVersion;
  nth(words_, kHeaderWriteCursor) = kHeaderWords;

  nth(words_, kHeaderStringCursor) = 0;
}

void OpBuffer::assign(std::span<const std::uint32_t> words, std::span<const std::uint8_t> strings) {
  words_.assign(words.begin(), words.end());

  if (words_.size() < kHeaderWords) words_.resize(kHeaderWords, 0);
  strings_.assign(strings.begin(), strings.end());
}

}  // namespace scx::tree
