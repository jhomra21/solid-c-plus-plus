add_executable(scx-hello-window main.cc options.cc hello_app.cc)
target_link_libraries(scx-hello-window PRIVATE scx::core scx::platform scx::native_platform scx::gpu scx::text scx::image)
target_compile_definitions(scx-hello-window PRIVATE
  SCX_DEFAULT_FONT_PATH="${CMAKE_SOURCE_DIR}/assets/fonts/Inter-Regular.ttf")
scx_target_defaults(scx-hello-window)
if(WIN32)
  scx_copy_d3d_runtime(scx-hello-window)
endif()
