add_executable(scx-hello main.cc)
target_link_libraries(scx-hello PRIVATE scx::runner)
scx_target_defaults(scx-hello)
if(WIN32)
  scx_copy_d3d_runtime(scx-hello)
endif()

# The Solid twin: app.tsx, built from @scx/primitives and @scx/tokens.
scx_solid_app(scx-hello-solid NAME hello-solid APP "${CMAKE_CURRENT_SOURCE_DIR}/app.tsx" MAIN solid_main.cc)
