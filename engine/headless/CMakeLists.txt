add_executable(scx-ops-replay ops_replay.cc)
target_link_libraries(scx-ops-replay PRIVATE scx::core scx::tree scx::text)
target_compile_definitions(scx-ops-replay PRIVATE
  SCX_DEFAULT_FONT_PATH="${CMAKE_SOURCE_DIR}/assets/fonts/Inter-Regular.ttf")
scx_target_defaults(scx-ops-replay)
if(WIN32)
  scx_copy_d3d_runtime(scx-ops-replay)
endif()

include(${CMAKE_CURRENT_LIST_DIR}/fuzz_sources.cmake)
add_executable(scx-ops-fuzz ${SCX_FUZZ_SOURCES})
target_include_directories(scx-ops-fuzz PRIVATE ${CMAKE_CURRENT_LIST_DIR})
target_link_libraries(scx-ops-fuzz PRIVATE scx::core scx::tree scx::text)
target_compile_definitions(scx-ops-fuzz PRIVATE
  SCX_DEFAULT_FONT_PATH="${CMAKE_SOURCE_DIR}/assets/fonts/Inter-Regular.ttf")
scx_target_defaults(scx-ops-fuzz)
if(MSVC)
  # getenv is fine here: SCX_DAMAGE_CHECK is read once at startup.
  target_compile_definitions(scx-ops-fuzz PRIVATE _CRT_SECURE_NO_WARNINGS)
endif()
if(WIN32)
  scx_copy_d3d_runtime(scx-ops-fuzz)
endif()

# Edits random trees straight on Yoga and compares each with a fresh one (D-67).
add_executable(scx-layout-fuzz layout_fuzz.cc layout_case.cc fuzz_hash.cc)
target_include_directories(scx-layout-fuzz PRIVATE ${CMAKE_CURRENT_LIST_DIR})
target_link_libraries(scx-layout-fuzz PRIVATE scx::core scx::tree scx::yoga)
scx_target_defaults(scx-layout-fuzz)
