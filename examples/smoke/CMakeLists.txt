add_executable(scx-smoke main.cc)
target_link_libraries(scx-smoke PRIVATE scx::core)
scx_target_defaults(scx-smoke)
