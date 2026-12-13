# The macOS benchmark helper (D-38): lists an app's window and samples its pixels from outside.
add_executable(scx-bench-mac screen_sampler_mac.cc)
target_link_libraries(scx-bench-mac PRIVATE scx::core "-framework CoreGraphics" "-framework CoreFoundation")
scx_target_defaults(scx-bench-mac)

# The bare Metal baseline for the macOS memory limit (D-53): same window, a clear loop, no Dawn and no scx.
add_executable(scx-bare-metal-mac bare_metal_mac.mm)
set_target_properties(scx-bare-metal-mac PROPERTIES OBJCXX_STANDARD 23 OBJCXX_STANDARD_REQUIRED ON)
target_compile_options(scx-bare-metal-mac PRIVATE $<$<COMPILE_LANGUAGE:OBJCXX>:-fobjc-arc>)
target_link_libraries(scx-bare-metal-mac PRIVATE "-framework AppKit" "-framework CoreVideo" "-framework Metal" "-framework QuartzCore")
