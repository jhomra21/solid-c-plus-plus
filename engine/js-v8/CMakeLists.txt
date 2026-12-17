# The only target that includes V8 headers (D-11). Everything else uses scx::js.
add_library(scx-js-v8 STATIC src/platform.cc src/v8_runtime.cc src/watchdog.cc src/backend_v8.cc)
add_library(scx::js_v8 ALIAS scx-js-v8)
target_include_directories(scx-js-v8 PUBLIC include PRIVATE src)
target_link_libraries(scx-js-v8 PUBLIC scx::js PRIVATE scx::v8 scx::core)
target_compile_features(scx-js-v8 PUBLIC cxx_std_23)
scx_target_defaults(scx-js-v8)
