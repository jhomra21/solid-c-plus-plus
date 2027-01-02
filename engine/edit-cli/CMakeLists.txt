include(${CMAKE_CURRENT_LIST_DIR}/sources.cmake)
add_executable(scx-edit-cli ${SCX_EDIT_CLI_SOURCES})
target_link_libraries(scx-edit-cli PRIVATE scx::edit)
scx_target_defaults(scx-edit-cli)
