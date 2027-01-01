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

# Makes Windows call the window back while the loop sleeps and between two waits (tools/e2e/wake.test.ts).
add_executable(scx-wake-lab wake-lab/main.cc)
target_link_libraries(scx-wake-lab PRIVATE scx::win user32)
target_compile_definitions(scx-wake-lab PRIVATE UNICODE _UNICODE WIN32_LEAN_AND_MEAN NOMINMAX)
scx_target_defaults(scx-wake-lab)
