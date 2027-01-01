include(${CMAKE_CURRENT_LIST_DIR}/sources.cmake)
add_executable(scx-text-lab-cli ${SCX_TEXT_LAB_SOURCES})
target_include_directories(scx-text-lab-cli PRIVATE ${CMAKE_CURRENT_LIST_DIR})
# inside.cc reads the library's own headers, and so those of its libraries.
target_include_directories(scx-text-lab-cli PRIVATE ${CMAKE_SOURCE_DIR}/engine/text/src)
target_link_libraries(scx-text-lab-cli PRIVATE scx::core scx::text scx::freetype scx::harfbuzz scx::sheenbidi)
scx_target_defaults(scx-text-lab-cli)