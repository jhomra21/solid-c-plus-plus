# The macOS benchmark helper (D-38): lists an app's window and samples its pixels from outside.
add_executable(scx-bench-mac screen_sampler_mac.cc)
target_link_libraries(scx-bench-mac PRIVATE scx::core "-framework CoreGraphics" "-framework CoreFoundation")
scx_target_defaults(scx-bench-mac)
