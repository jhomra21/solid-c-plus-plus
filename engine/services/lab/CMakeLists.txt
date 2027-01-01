# scx-services-lab: a JS app host whose services tools/e2e/services.test.ts calls. They hang, throw and answer badly on purpose, so no
# release build has it.
if(SCX_PLANTED_BUGS)
  add_executable(scx-services-lab main.cc test_services.cc)
  target_link_libraries(scx-services-lab PRIVATE scx::runner scx::services)
  scx_target_defaults(scx-services-lab)
  if(WIN32)
    scx_copy_d3d_runtime(scx-services-lab)
  endif()
endif()
