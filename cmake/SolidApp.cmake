# scx_solid_app(<target> NAME <bundle name> APP <app.tsx> MAIN <main.cc>)
#
# An executable that runs a Solid app: the app is bundled by Bun (packages/solid/bundle.ts, the "app" target, which
# leaves @scx/solid to the runtime script) into build/<preset>/bundles/<NAME>.js, and main.cc calls scx::run with
# SCX_DEFAULT_BUNDLE_PATH. --bundle overrides the path at run time. The app's own imports (@scx/primitives and
# @scx/tokens) are bundled into it.
function(scx_solid_app target)
  cmake_parse_arguments(ARG "" "NAME;APP;MAIN" "" ${ARGN})
  find_program(SCX_BUN bun REQUIRED)
  set(bundle "${CMAKE_BINARY_DIR}/bundles/${ARG_NAME}.js")
  file(GLOB package_sources CONFIGURE_DEPENDS
    "${CMAKE_SOURCE_DIR}/packages/solid/src/*.ts"
    "${CMAKE_SOURCE_DIR}/packages/primitives/src/*.ts"
    "${CMAKE_SOURCE_DIR}/packages/primitives/src/*.tsx"
    "${CMAKE_SOURCE_DIR}/packages/tokens/src/*.ts")
  add_custom_command(
    OUTPUT "${bundle}"
    COMMAND "${SCX_BUN}" "${CMAKE_SOURCE_DIR}/packages/solid/bundle.ts" --app "${ARG_APP}" "${bundle}"
    DEPENDS "${ARG_APP}" "${CMAKE_SOURCE_DIR}/packages/solid/bundle.ts" ${package_sources}
            "${CMAKE_SOURCE_DIR}/schema/generated/schema.ts" "${CMAKE_SOURCE_DIR}/schema/generated/shorthands.ts"
    WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    COMMENT "Bundling ${ARG_NAME}"
    VERBATIM)
  add_custom_target(${target}-bundle ALL DEPENDS "${bundle}")

  add_executable(${target} "${ARG_MAIN}")
  add_dependencies(${target} ${target}-bundle)
  target_link_libraries(${target} PRIVATE scx::runner)
  target_compile_definitions(${target} PRIVATE SCX_DEFAULT_BUNDLE_PATH="${bundle}")
  scx_target_defaults(${target})
  if(WIN32)
    scx_copy_d3d_runtime(${target})
  endif()
endfunction()
