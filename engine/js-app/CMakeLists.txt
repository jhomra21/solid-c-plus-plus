# The native side every JS app shares: a JS runtime (whichever backend this build has), a Document, the Host bridge and the frame order.
add_library(scx-js-app STATIC src/js_app.cc)
add_library(scx::js_app ALIAS scx-js-app)
target_include_directories(scx-js-app PUBLIC include)
target_link_libraries(scx-js-app PUBLIC scx::js_host scx::js_backend scx::js scx::tree scx::text scx::core)
target_compile_features(scx-js-app PUBLIC cxx_std_23)
scx_target_defaults(scx-js-app)
