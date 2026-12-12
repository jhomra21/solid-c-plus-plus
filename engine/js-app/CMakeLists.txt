# The native side every JS app shares: a JS runtime (whichever backend this build has), a Document, the Host bridge and the frame order.
add_library(scx-js-app STATIC src/js_app.cc)
add_library(scx::js_app ALIAS scx-js-app)
target_include_directories(scx-js-app PUBLIC include)
target_link_libraries(scx-js-app PUBLIC scx::js_host scx::js_backend scx::js scx::tree scx::text scx::core)
target_compile_features(scx-js-app PUBLIC cxx_std_23)
scx_target_defaults(scx-js-app)

# The shared runtime script (Solid and the renderer, no app code) is bundled once; on V8 it is also turned into a
# startup snapshot and a code cache by scx-js-snapshot, after the bundle (D-46). The apps' own scripts are small
# and run after it. A JavaScriptCore build has no tool and no image: it evaluates the runtime script.
find_program(SCX_BUN bun REQUIRED)
set(SCX_SOLID_RUNTIME "${CMAKE_BINARY_DIR}/bundles/scx-solid-runtime.js")
set(SCX_SOLID_SNAPSHOT "")
set(SCX_SOLID_CODE_CACHE "")
file(GLOB SCX_SOLID_RUNTIME_SOURCES CONFIGURE_DEPENDS "${CMAKE_SOURCE_DIR}/packages/solid/src/*.ts")
add_custom_command(
  OUTPUT "${SCX_SOLID_RUNTIME}"
  COMMAND "${SCX_BUN}" "${CMAKE_SOURCE_DIR}/packages/solid/bundle.ts" --runtime "${SCX_SOLID_RUNTIME}"
  DEPENDS "${CMAKE_SOURCE_DIR}/packages/solid/bundle.ts" ${SCX_SOLID_RUNTIME_SOURCES}
          "${CMAKE_SOURCE_DIR}/schema/generated/schema.ts"
  WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
  COMMENT "Bundling the Solid runtime script"
  VERBATIM)
set(SCX_SOLID_STARTUP_OUTPUTS "${SCX_SOLID_RUNTIME}")
if(SCX_JS_BACKEND STREQUAL "v8")
  set(SCX_SOLID_SNAPSHOT "${CMAKE_BINARY_DIR}/bundles/scx-solid-runtime.snapshot")
  set(SCX_SOLID_CODE_CACHE "${CMAKE_BINARY_DIR}/bundles/scx-solid-runtime.codecache")
  add_custom_command(
    OUTPUT "${SCX_SOLID_SNAPSHOT}"
    COMMAND scx-js-snapshot snapshot --script "${SCX_SOLID_RUNTIME}" --out "${SCX_SOLID_SNAPSHOT}"
    DEPENDS scx-js-snapshot "${SCX_SOLID_RUNTIME}"
    COMMENT "Snapshotting the Solid runtime script"
    VERBATIM)
  add_custom_command(
    OUTPUT "${SCX_SOLID_CODE_CACHE}"
    COMMAND scx-js-snapshot code-cache --script "${SCX_SOLID_RUNTIME}" --out "${SCX_SOLID_CODE_CACHE}"
    DEPENDS scx-js-snapshot "${SCX_SOLID_RUNTIME}"
    COMMENT "Caching the compiled Solid runtime script"
    VERBATIM)
  list(APPEND SCX_SOLID_STARTUP_OUTPUTS "${SCX_SOLID_SNAPSHOT}" "${SCX_SOLID_CODE_CACHE}")
endif()
add_custom_target(scx-solid-startup ALL DEPENDS ${SCX_SOLID_STARTUP_OUTPUTS})
add_dependencies(scx-js-app scx-solid-startup)
target_compile_definitions(scx-js-app PRIVATE
  SCX_SOLID_RUNTIME_PATH="${SCX_SOLID_RUNTIME}"
  SCX_SOLID_SNAPSHOT_PATH="${SCX_SOLID_SNAPSHOT}"
  SCX_SOLID_CODE_CACHE_PATH="${SCX_SOLID_CODE_CACHE}")
