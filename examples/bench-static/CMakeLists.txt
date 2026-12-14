# engine/core/alloc/alloc_counter.cc replaces the global operator new for this executable only, so
# perf.json's allocsPerFrame is counted (D-58 F).
add_executable(scx-bench-static main.cc "${CMAKE_SOURCE_DIR}/engine/core/alloc/alloc_counter.cc")
target_link_libraries(scx-bench-static PRIVATE scx::runner)
scx_target_defaults(scx-bench-static)
if(WIN32)
  scx_copy_d3d_runtime(scx-bench-static)
endif()
