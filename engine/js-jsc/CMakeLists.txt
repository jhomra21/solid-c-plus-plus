# JavaScriptCore behind scx::js::Runtime (M3b). The only target that includes JavaScriptCore headers. It uses the
# system framework through its C API, so it adds nothing to the app's size. macOS only: the whole directory is
# added under APPLE, and every file is named *_mac so Windows lint skips it (D-33).
add_library(scx-js-jsc STATIC
  src/backend_mac.cc
  src/jsc_runtime_mac.cc
  src/jsc_strings_mac.cc
  src/memory_watchdog_mac.cc)
add_library(scx::js_jsc ALIAS scx-js-jsc)
target_include_directories(scx-js-jsc PRIVATE src)
target_link_libraries(scx-js-jsc PUBLIC scx::js PRIVATE scx::core "-framework JavaScriptCore" "-framework CoreFoundation")
target_compile_features(scx-js-jsc PUBLIC cxx_std_23)
scx_target_defaults(scx-js-jsc)
