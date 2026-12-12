# The bundle is built by Bun (packages/solid/bundle.ts) and read at run time; --bundle overrides it.
find_program(SCX_BUN bun REQUIRED)
set(RUNE_HELLO_SOLID_BUNDLE "${CMAKE_BINARY_DIR}/bundles/rune-hello-solid.js")
file(GLOB SCX_SOLID_SOURCES CONFIGURE_DEPENDS "${CMAKE_SOURCE_DIR}/packages/solid/src/*.ts")
add_custom_command(
  OUTPUT "${RUNE_HELLO_SOLID_BUNDLE}"
  COMMAND "${SCX_BUN}" "${CMAKE_SOURCE_DIR}/packages/solid/bundle.ts" --app
          "${CMAKE_CURRENT_SOURCE_DIR}/app.tsx" "${RUNE_HELLO_SOLID_BUNDLE}"
  DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/app.tsx" "${CMAKE_SOURCE_DIR}/packages/solid/bundle.ts"
          ${SCX_SOLID_SOURCES} "${CMAKE_SOURCE_DIR}/schema/generated/schema.ts"
  WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
  COMMENT "Bundling rune-hello-solid"
  VERBATIM)
add_custom_target(scx-rune-hello-solid-bundle ALL DEPENDS "${RUNE_HELLO_SOLID_BUNDLE}")

add_executable(scx-rune-hello-solid main.cc options.cc app.cc)
add_dependencies(scx-rune-hello-solid scx-rune-hello-solid-bundle)
target_link_libraries(scx-rune-hello-solid PRIVATE scx::core scx::platform scx::native_platform
  scx::gpu scx::text scx::image scx::tree scx::headless scx::js_app)
target_compile_definitions(scx-rune-hello-solid PRIVATE
  SCX_FONT_DIR="${CMAKE_SOURCE_DIR}/assets/fonts"
  SCX_DEFAULT_BUNDLE_PATH="${RUNE_HELLO_SOLID_BUNDLE}")
scx_target_defaults(scx-rune-hello-solid)
if(WIN32)
  scx_copy_d3d_runtime(scx-rune-hello-solid)
endif()
