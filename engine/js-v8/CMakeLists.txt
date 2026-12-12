# The only target that includes V8 headers (D-11). Everything else uses scx::js.
add_library(scx-js-v8 STATIC src/platform.cc src/v8_runtime.cc src/backend_v8.cc src/blob_format.cc
  src/startup_image.cc src/snapshot.cc)
add_library(scx::js_v8 ALIAS scx-js-v8)
target_include_directories(scx-js-v8 PUBLIC include PRIVATE src)
target_link_libraries(scx-js-v8 PUBLIC scx::js PRIVATE scx::v8 scx::core)
target_compile_features(scx-js-v8 PUBLIC cxx_std_23)
scx_target_defaults(scx-js-v8)

# Builds the startup images of the shared runtime script at build time (D-46). V8 only: JavaScriptCore
# builds have no such tool and need none. It links Dawn for one reason: the Windows V8 library we link is trimmed of
# Abseil's zone_info_source (it duplicates Dawn's copy, D-43), so the tool needs Dawn's. The linker takes that one member.
add_executable(scx-js-snapshot tool/snapshot_main.cc)
target_link_libraries(scx-js-snapshot PRIVATE scx::js_v8 scx::core scx::dawn)
scx_target_defaults(scx-js-snapshot)
