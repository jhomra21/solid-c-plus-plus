# The native side every JS app shares: a JS runtime (whichever backend this build has), a Document, the Host bridge and the frame order.
add_library(scx-js-app STATIC src/js_app.cc)
add_library(scx::js_app ALIAS scx-js-app)
target_include_directories(scx-js-app PUBLIC include)
target_link_libraries(scx-js-app PUBLIC scx::js_host scx::js_backend scx::js scx::tree scx::text scx::core)
target_compile_features(scx-js-app PUBLIC cxx_std_23)
scx_target_defaults(scx-js-app)

# The shared runtime script (Solid and the renderer, no app code) is bundled once. The apps' own scripts are small and
# run after it.
find_program(SCX_BUN bun REQUIRED)
set(SCX_SOLID_RUNTIME "${CMAKE_BINARY_DIR}/bundles/scx-solid-runtime.js")
file(GLOB SCX_SOLID_RUNTIME_SOURCES CONFIGURE_DEPENDS "${CMAKE_SOURCE_DIR}/packages/solid/src/*.ts")
add_custom_command(
  OUTPUT "${SCX_SOLID_RUNTIME}"
  COMMAND "${SCX_BUN}" "${CMAKE_SOURCE_DIR}/packages/solid/bundle.ts" --runtime "${SCX_SOLID_RUNTIME}"
  DEPENDS "${CMAKE_SOURCE_DIR}/packages/solid/bundle.ts" ${SCX_SOLID_RUNTIME_SOURCES}
          "${CMAKE_SOURCE_DIR}/schema/generated/schema.ts"
  WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
  COMMENT "Bundling the Solid runtime script"
  VERBATIM)
add_custom_target(scx-solid-startup ALL DEPENDS "${SCX_SOLID_RUNTIME}")
add_dependencies(scx-js-app scx-solid-startup)
target_compile_definitions(scx-js-app PRIVATE SCX_SOLID_RUNTIME_PATH="${SCX_SOLID_RUNTIME}")
