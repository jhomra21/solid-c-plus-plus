# The sources of scx-edit-cli, for the native build here and the WebAssembly build in engine/wasm. The allocation counter
# replaces operator new in this executable only (scx/core/alloc_counter.h).
set(SCX_EDIT_CLI_SOURCES
  ${CMAKE_SOURCE_DIR}/engine/edit-cli/main.cc
  ${CMAKE_SOURCE_DIR}/engine/edit-cli/driver.cc
  ${CMAKE_SOURCE_DIR}/engine/edit-cli/reader.cc
  ${CMAKE_SOURCE_DIR}/engine/edit-cli/columns.cc
  ${CMAKE_SOURCE_DIR}/engine/core/alloc/alloc_counter.cc)
