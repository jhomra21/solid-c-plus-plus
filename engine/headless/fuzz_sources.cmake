# The scx-ops-fuzz sources, shared by the native target (engine/headless) and the WebAssembly one (engine/wasm).
set(SCX_FUZZ_SOURCES
  ${CMAKE_CURRENT_LIST_DIR}/ops_fuzz.cc
  ${CMAKE_CURRENT_LIST_DIR}/fuzz_batch.cc
  ${CMAKE_CURRENT_LIST_DIR}/fuzz_flood.cc
  ${CMAKE_CURRENT_LIST_DIR}/fuzz_gen.cc
  ${CMAKE_CURRENT_LIST_DIR}/fuzz_hash.cc
  ${CMAKE_CURRENT_LIST_DIR}/fuzz_mutate.cc
  ${CMAKE_CURRENT_LIST_DIR}/fuzz_run.cc
  ${CMAKE_CURRENT_LIST_DIR}/fuzz_stats.cc)
