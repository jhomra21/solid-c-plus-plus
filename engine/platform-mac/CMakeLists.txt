add_library(scx-mac STATIC src/window_state.cc src/cocoa_window.mm)
add_library(scx::mac ALIAS scx-mac)
target_link_libraries(scx-mac PUBLIC scx::platform PRIVATE "-framework AppKit" "-framework QuartzCore"
                                     "-framework Metal")
target_compile_features(scx-mac PUBLIC cxx_std_23)
set_target_properties(scx-mac PROPERTIES OBJCXX_STANDARD 23 OBJCXX_STANDARD_REQUIRED ON)
# ARC is for the Objective-C++ sources only; the C++ ones never see it.
target_compile_options(scx-mac PRIVATE $<$<COMPILE_LANGUAGE:OBJCXX>:-fobjc-arc>)
scx_target_defaults(scx-mac)

# Fires each window callback while the run loop sleeps (tools/e2e/wake.test.ts).
add_executable(scx-wake-lab wake-lab/main.mm)
target_link_libraries(scx-wake-lab PRIVATE scx::mac "-framework AppKit")
set_target_properties(scx-wake-lab PROPERTIES OBJCXX_STANDARD 23 OBJCXX_STANDARD_REQUIRED ON)
target_compile_options(scx-wake-lab PRIVATE $<$<COMPILE_LANGUAGE:OBJCXX>:-fobjc-arc>)
scx_target_defaults(scx-wake-lab)

# Apps link this to get platform::create_window() for the host platform.
add_library(scx-native-platform INTERFACE)
add_library(scx::native_platform ALIAS scx-native-platform)
target_link_libraries(scx-native-platform INTERFACE scx::mac)
