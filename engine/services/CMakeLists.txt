# Shows that the thread sanitizer reports a race (tools/e2e/race.test.ts). It has one on purpose, so no release build has it.
if(SCX_PLANTED_BUGS)
  find_package(Threads REQUIRED)
  add_executable(scx-race-lab race-lab/main.cc)
  target_compile_features(scx-race-lab PRIVATE cxx_std_23)
  target_link_libraries(scx-race-lab PRIVATE Threads::Threads)
  scx_target_defaults(scx-race-lab)
endif()
