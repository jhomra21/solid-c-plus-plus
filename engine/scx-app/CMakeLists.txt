# scx-app: the generic JS app host. `scx-app --bundle app.js` runs any app script made by packages/solid/bundle.ts --app, with
# every flag of scx::run (engine/scx/README.md). `scx dev` launches it (Phase 2 M6).
add_executable(scx-app main.cc)
target_link_libraries(scx-app PRIVATE scx::runner)
scx_target_defaults(scx-app)
if(WIN32)
  scx_copy_d3d_runtime(scx-app)
endif()
