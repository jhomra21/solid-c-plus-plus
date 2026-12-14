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

# The runner behind scx::run: native only, it needs a window layer.
if(NOT EMSCRIPTEN)
add_library(scx-runner STATIC src/run.cc src/flags.cc src/headless_run.cc src/windowed_run.cc
  src/cx_core.cc src/json.cc src/trace.cc src/app_runtime.cc src/script_parse.cc src/script_run.cc src/bench.cc src/bench_edit.cc)
add_library(scx::runner ALIAS scx-runner)
target_link_libraries(scx-runner PUBLIC scx::frame scx::core scx::platform scx::native_platform
  scx::gpu scx::text scx::image scx::tree)
target_compile_definitions(scx-runner PRIVATE SCX_FONT_DIR="${CMAKE_SOURCE_DIR}/assets/fonts")
scx_target_defaults(scx-runner)
endif()
