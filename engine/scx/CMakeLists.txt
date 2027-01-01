# The frame pipeline (layout, paint, atlas upload, render for one document). The browser build links it too.
add_library(scx-frame STATIC src/frame_renderer.cc)
add_library(scx::frame ALIAS scx-frame)
target_include_directories(scx-frame PUBLIC include)
target_link_libraries(scx-frame PUBLIC scx::core scx::tree scx::gpu scx::text)
target_compile_features(scx-frame PUBLIC cxx_std_23)
if(MSVC)
  # getenv is fine here: SCX_BATCH is read once, when the renderer is made.
  target_compile_definitions(scx-frame PRIVATE _CRT_SECURE_NO_WARNINGS)
endif()
scx_target_defaults(scx-frame)

# The script machine: the one interpreter of --script steps. The native runner and the WebAssembly module both loop it, so it
# links against the tree only (no window, no JS engine).
add_library(scx-script STATIC src/script_parse.cc src/script_machine.cc)
add_library(scx::script ALIAS scx-script)
target_include_directories(scx-script PUBLIC include)
target_link_libraries(scx-script PUBLIC scx::core scx::tree)
target_compile_features(scx-script PUBLIC cxx_std_23)
scx_target_defaults(scx-script)

# The runner behind scx::run, for C++ apps (AppSpec) and JS apps (JsAppSpec): native only, it needs a window layer and a JS engine.
if(NOT EMSCRIPTEN)
add_library(scx-runner STATIC src/run.cc src/flags.cc src/headless_run.cc src/windowed_run.cc
  src/cx_core.cc src/trace.cc src/app_runtime.cc src/script_run.cc src/drive.cc src/scene_file.cc src/bench.cc src/bench_edit.cc
  src/js_app.cc src/js_driver.cc src/js_run.cc src/dev_watch.cc src/dev_reload.cc src/reload_handoff.cc)
add_library(scx::runner ALIAS scx-runner)
target_link_libraries(scx-runner PUBLIC scx::script scx::frame scx::core scx::platform scx::native_platform
  scx::gpu scx::text scx::image scx::tree scx::js scx::js_host scx::js_backend scx::runtime scx::services)
target_compile_definitions(scx-runner PRIVATE SCX_FONT_DIR="${CMAKE_SOURCE_DIR}/assets/fonts")
if(MSVC)
  # getenv is fine here: SCX_WATCHDOG_MS is read once per run, on the main thread.
  target_compile_definitions(scx-runner PRIVATE _CRT_SECURE_NO_WARNINGS)
endif()
scx_target_defaults(scx-runner)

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
add_dependencies(scx-runner scx-solid-startup)
target_compile_definitions(scx-runner PRIVATE SCX_SOLID_RUNTIME_PATH="${SCX_SOLID_RUNTIME}")
endif()
