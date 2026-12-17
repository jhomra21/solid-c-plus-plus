add_executable(scx-cards main.cc)
target_link_libraries(scx-cards PRIVATE scx::runner)
scx_target_defaults(scx-cards)
if(WIN32)
  scx_copy_d3d_runtime(scx-cards)
endif()

# The Solid twin: app.tsx.
scx_solid_app(scx-cards-solid NAME cards-solid APP "${CMAKE_CURRENT_SOURCE_DIR}/app.tsx" MAIN solid_main.cc)
