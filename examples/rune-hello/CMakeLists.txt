add_executable(scx-rune-hello main.cc options.cc scene.cc app.cc)
target_link_libraries(scx-rune-hello PRIVATE scx::core scx::platform scx::native_platform scx::gpu
  scx::text scx::image scx::tree scx::headless)
target_compile_definitions(scx-rune-hello PRIVATE
  SCX_FONT_DIR="${CMAKE_SOURCE_DIR}/assets/fonts")
scx_target_defaults(scx-rune-hello)
if(WIN32)
  scx_copy_d3d_runtime(scx-rune-hello)
endif()
