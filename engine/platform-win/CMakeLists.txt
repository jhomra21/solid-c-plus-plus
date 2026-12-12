add_library(scx-win STATIC src/win32_window.cc)
add_library(scx::win ALIAS scx-win)
target_link_libraries(scx-win PUBLIC scx::platform PRIVATE user32 dwmapi)
target_compile_features(scx-win PUBLIC cxx_std_23)
target_compile_definitions(scx-win PRIVATE UNICODE _UNICODE WIN32_LEAN_AND_MEAN NOMINMAX)
scx_target_defaults(scx-win)

# Apps link this to get platform::create_window() for the host platform.
add_library(scx-native-platform INTERFACE)
add_library(scx::native_platform ALIAS scx-native-platform)
target_link_libraries(scx-native-platform INTERFACE scx::win)
