# The only target that includes V8 headers (D-11). Everything else uses scx::js.
add_library(scx-js-v8 STATIC src/platform.cc src/v8_runtime.cc)
add_library(scx::js_v8 ALIAS scx-js-v8)
target_include_directories(scx-js-v8 PUBLIC include PRIVATE src)
target_link_libraries(scx-js-v8 PUBLIC scx::js PRIVATE scx::v8 scx::core)
target_compile_features(scx-js-v8 PUBLIC cxx_std_23)
scx_target_defaults(scx-js-v8)

# scx-js-run: evaluates scripts and prints what happened as JSON. The E2E tests drive it (tools/e2e/js-bridge.test.ts).
add_executable(scx-js-run js_run.cc)
target_link_libraries(scx-js-run PRIVATE scx::js_v8 scx::js_host scx::js scx::tree scx::text scx::core)
target_compile_definitions(scx-js-run PRIVATE
  SCX_DEFAULT_FONT_PATH="${CMAKE_SOURCE_DIR}/assets/fonts/Inter-Regular.ttf")
scx_target_defaults(scx-js-run)
