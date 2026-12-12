# The bundle is built by Bun (packages/solid/bundle.ts) and read at run time; --bundle overrides it.
find_program(SCX_BUN bun REQUIRED)
set(HELLO_SOLID_BUNDLE "${CMAKE_BINARY_DIR}/bundles/hello-solid.js")
file(GLOB SCX_SOLID_SOURCES CONFIGURE_DEPENDS "${CMAKE_SOURCE_DIR}/packages/solid/src/*.ts")
add_custom_command(
  OUTPUT "${HELLO_SOLID_BUNDLE}"
  COMMAND "${SCX_BUN}" "${CMAKE_SOURCE_DIR}/packages/solid/bundle.ts" --app
          "${CMAKE_CURRENT_SOURCE_DIR}/app.tsx" "${HELLO_SOLID_BUNDLE}"
  DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/app.tsx" "${CMAKE_SOURCE_DIR}/packages/solid/bundle.ts"
          ${SCX_SOLID_SOURCES} "${CMAKE_SOURCE_DIR}/schema/generated/schema.ts"
  WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
  COMMENT "Bundling hello-solid"
  VERBATIM)
add_custom_target(scx-hello-solid-bundle ALL DEPENDS "${HELLO_SOLID_BUNDLE}")

add_executable(scx-hello-solid main.cc options.cc solid_app.cc)
add_dependencies(scx-hello-solid scx-hello-solid-bundle)
target_link_libraries(scx-hello-solid PRIVATE scx::core scx::platform scx::native_platform scx::gpu
  scx::text scx::image scx::tree scx::headless scx::js_app)
target_compile_definitions(scx-hello-solid PRIVATE
  SCX_DEFAULT_FONT_PATH="${CMAKE_SOURCE_DIR}/assets/fonts/Inter-Regular.ttf"
  SCX_DEFAULT_BUNDLE_PATH="${HELLO_SOLID_BUNDLE}")
scx_target_defaults(scx-hello-solid)
if(WIN32)
  scx_copy_d3d_runtime(scx-hello-solid)
endif()
