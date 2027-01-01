add_library(scx-core STATIC src/version.cc src/startup_trace.cc src/stats.cc src/planted.cc src/json.cc src/utf8.cc)
add_library(scx::core ALIAS scx-core)
target_include_directories(scx-core PUBLIC include)
target_compile_features(scx-core PUBLIC cxx_std_23)
if(MSVC)
  # getenv is fine here: SCX_TRACE_STARTUP is read once at load.
  target_compile_definitions(scx-core PRIVATE _CRT_SECURE_NO_WARNINGS)
endif()
scx_target_defaults(scx-core)
