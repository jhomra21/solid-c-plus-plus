include(${CMAKE_CURRENT_LIST_DIR}/sources.cmake)
add_executable(scx-text-lab-cli ${SCX_TEXT_LAB_SOURCES})
# scx/src/json.h is the one JSON reader of the engine; scx::script holds it.
target_include_directories(scx-text-lab-cli PRIVATE ${CMAKE_CURRENT_LIST_DIR} ${CMAKE_SOURCE_DIR}/engine/scx/src)
target_link_libraries(scx-text-lab-cli PRIVATE scx::core scx::text scx::script)
scx_target_defaults(scx-text-lab-cli)