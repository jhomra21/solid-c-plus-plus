# scx-gen: the generated app of tools/tear (tear T2) as a C++ app: it reads a spec and builds it with the builder, Cx and the
# Reconciler. A test host, not a product; it ships in the build so the tear tests and the sanitizer job can run it.
add_executable(scx-gen main.cc gen_spec.cc)
target_link_libraries(scx-gen PRIVATE scx::runner)
scx_target_defaults(scx-gen)
if(MSVC)
  # getenv is fine here: SCX_GEN_SPEC is read once, before the app starts.
  target_compile_definitions(scx-gen PRIVATE _CRT_SECURE_NO_WARNINGS)
endif()
if(WIN32)
  scx_copy_d3d_runtime(scx-gen)
endif()
