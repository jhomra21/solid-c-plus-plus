# The bundle is built by Bun (packages/solid/bundle.ts) and read at run time; --bundle overrides it.
find_program(SCX_BUN bun REQUIRED)
set(STRESS_DAW_BUNDLE "${CMAKE_BINARY_DIR}/bundles/stress-daw.js")
file(GLOB SCX_SOLID_SOURCES CONFIGURE_DEPENDS "${CMAKE_SOURCE_DIR}/packages/solid/src/*.ts")
file(GLOB STRESS_DAW_APP CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/app/*.ts"
  "${CMAKE_CURRENT_SOURCE_DIR}/app/*.tsx")
add_custom_command(
  OUTPUT "${STRESS_DAW_BUNDLE}"
  COMMAND "${SCX_BUN}" "${CMAKE_SOURCE_DIR}/packages/solid/bundle.ts" --app
          "${CMAKE_CURRENT_SOURCE_DIR}/app/main.tsx" "${STRESS_DAW_BUNDLE}"
  DEPENDS ${STRESS_DAW_APP} "${CMAKE_SOURCE_DIR}/packages/solid/bundle.ts"
          ${SCX_SOLID_SOURCES} "${CMAKE_SOURCE_DIR}/schema/generated/schema.ts"
  WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
  COMMENT "Bundling stress-daw"
  VERBATIM)
add_custom_target(scx-stress-daw-bundle ALL DEPENDS "${STRESS_DAW_BUNDLE}")

# engine/core/alloc/alloc_counter.cc replaces the global operator new for this executable only (perf.json allocsPerFrame, D-58 F).
add_executable(scx-stress-daw main.cc options.cc app.cc stress.cc run.cc report.cc
  transport.cc "${CMAKE_SOURCE_DIR}/engine/core/alloc/alloc_counter.cc")
add_dependencies(scx-stress-daw scx-stress-daw-bundle)
target_link_libraries(scx-stress-daw PRIVATE scx::core scx::platform scx::native_platform
  scx::gpu scx::text scx::image scx::tree scx::frame scx::js_app scx::js)
target_compile_definitions(scx-stress-daw PRIVATE
  SCX_FONT_DIR="${CMAKE_SOURCE_DIR}/assets/fonts"
  SCX_DEFAULT_BUNDLE_PATH="${STRESS_DAW_BUNDLE}")
scx_target_defaults(scx-stress-daw)
if(WIN32)
  # report.cc reads SCX_PRESENT_MODE with getenv, as engine/gpu does.
  target_compile_definitions(scx-stress-daw PRIVATE _CRT_SECURE_NO_WARNINGS)
  scx_copy_d3d_runtime(scx-stress-daw)
endif()
