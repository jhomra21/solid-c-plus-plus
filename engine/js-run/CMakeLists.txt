# scx-js-run: evaluates scripts on whichever backend this build has (scx::js_backend) and prints what happened as
# JSON. The E2E tests drive it (tools/e2e/js-bridge.test.ts).
add_executable(scx-js-run js_run.cc)
target_link_libraries(scx-js-run PRIVATE scx::js_backend scx::js_host scx::runtime scx::js scx::tree scx::text scx::core)
target_compile_definitions(scx-js-run PRIVATE
  SCX_DEFAULT_FONT_PATH="${CMAKE_SOURCE_DIR}/assets/fonts/Inter-Regular.ttf")
scx_target_defaults(scx-js-run)
