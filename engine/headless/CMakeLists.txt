add_executable(scx-ops-replay ops_replay.cc)
target_link_libraries(scx-ops-replay PRIVATE scx::core scx::tree scx::text)
target_compile_definitions(scx-ops-replay PRIVATE
  SCX_DEFAULT_FONT_PATH="${CMAKE_SOURCE_DIR}/assets/fonts/Inter-Regular.ttf")
scx_target_defaults(scx-ops-replay)
if(WIN32)
  scx_copy_d3d_runtime(scx-ops-replay)
endif()
