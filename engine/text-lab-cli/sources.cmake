# The sources of scx-text-lab-cli, for the native build here and the WebAssembly build in engine/wasm. The allocation counter
# replaces operator new in this executable only (scx/core/alloc_counter.h).
set(SCX_TEXT_LAB_SOURCES
  ${CMAKE_SOURCE_DIR}/engine/text-lab-cli/main.cc
  ${CMAKE_SOURCE_DIR}/engine/text-lab-cli/parse.cc
  ${CMAKE_SOURCE_DIR}/engine/text-lab-cli/text_lab.cc
  ${CMAKE_SOURCE_DIR}/engine/text-lab-cli/inside.cc
  ${CMAKE_SOURCE_DIR}/engine/core/alloc/alloc_counter.cc)