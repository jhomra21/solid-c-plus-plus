add_executable(scx-shorthand-lab main.cc)
target_link_libraries(scx-shorthand-lab PRIVATE scx::runner)
scx_target_defaults(scx-shorthand-lab)
if(WIN32)
  scx_copy_d3d_runtime(scx-shorthand-lab)
endif()

# The Solid twin: app.tsx writes the same elements as TS styles. The twin lists its styles by hand, so the
# comparison with cases.h (generated from the table's examples) is an independent check of the TS expansion.
scx_solid_app(scx-shorthand-lab-solid NAME shorthand-lab-solid APP "${CMAKE_CURRENT_SOURCE_DIR}/app.tsx"
  MAIN solid_main.cc)
