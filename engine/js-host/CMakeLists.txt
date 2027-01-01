# The Host bridge (plan section 2) and the frame session: everything between a JS runtime and the Document.
# Engine-agnostic: it links scx::js only, never a backend.
add_library(scx-js-host STATIC src/host_bridge.cc src/session.cc)
add_library(scx::js_host ALIAS scx-js-host)
target_include_directories(scx-js-host PUBLIC include)
target_link_libraries(scx-js-host PUBLIC scx::js scx::runtime scx::tree scx::services scx::core)
target_compile_features(scx-js-host PUBLIC cxx_std_23)
scx_target_defaults(scx-js-host)
