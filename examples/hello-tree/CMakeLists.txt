add_executable(scx-hello-tree main.cc options.cc scene.cc tree_app.cc)
target_link_libraries(scx-hello-tree PRIVATE scx::core scx::platform scx::native_platform scx::gpu
  scx::text scx::image scx::tree scx::headless)
target_compile_definitions(scx-hello-tree PRIVATE
  SCX_DEFAULT_FONT_PATH="${CMAKE_SOURCE_DIR}/assets/fonts/Inter-Regular.ttf")
scx_target_defaults(scx-hello-tree)
if(WIN32)
  scx_copy_d3d_runtime(scx-hello-tree)
endif()
