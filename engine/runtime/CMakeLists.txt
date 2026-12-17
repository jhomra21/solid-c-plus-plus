# scx-runtime: the globals a bare JS engine lacks (console, queueMicrotask, setTimeout and friends, performance.now),
# written against scx::js::Runtime so every backend gets them (D-61, plans/phase-2-design.md section 5, M2).
add_library(scx-runtime STATIC src/globals.cc src/timers.cc)
add_library(scx::runtime ALIAS scx-runtime)
target_include_directories(scx-runtime PUBLIC include)
target_link_libraries(scx-runtime PUBLIC scx::js scx::core)
target_compile_features(scx-runtime PUBLIC cxx_std_23)
scx_target_defaults(scx-runtime)
