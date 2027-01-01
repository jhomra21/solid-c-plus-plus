cmake_minimum_required(VERSION 3.28)

# CMake 3.28's link-line rules repeat static libraries for linkers that need it, and ld64 warns
# "ignoring duplicate libraries" for each repeat. CMP0156 (3.29) de-duplicates for linkers that do not need it.
if(POLICY CMP0156)
  cmake_policy(SET CMP0156 NEW)
endif()

# C is for third_party only (FreeType, SheenBidi, libunibreak).
project(scx LANGUAGES C CXX)

if(APPLE)
  # Objective-C++ is for the Cocoa glue in scx-mac and scx-gpu only (.mm files, built with ARC).
  enable_language(OBJCXX)
  set(CMAKE_OBJCXX_STANDARD 23)
  set(CMAKE_OBJCXX_STANDARD_REQUIRED ON)
  set(CMAKE_OBJCXX_EXTENSIONS OFF)
endif()

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
set(CMAKE_RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")

if(MSVC)
  add_compile_options(/W4 /permissive- /utf-8 /Zc:__cplusplus)
  # Dawn publishes its static library only built with /MD (and a 1.4 GB /MDd one), so every Windows
  # configuration uses the release CRT. Debug builds still have full debug info.
  set(CMAKE_MSVC_RUNTIME_LIBRARY MultiThreadedDLL)
else()
  # Clang defaults to -ffp-contract=on, which fuses a*b+c into one FMA on arm64 and changes results bit for bit. x64 MSVC
  # (SSE2, /fp:precise) never fuses, so layout and paint floats only match across the two OSes with fusing off (D-58).
  # third_party/ clears this directory property and repeats the flag for the code it builds (Yoga, HarfBuzz, FreeType).
  add_compile_options(-ffp-contract=off)
endif()

# Warnings become errors for our own targets only, never for third-party code.
function(scx_target_defaults target)
  if(MSVC)
    target_compile_options(${target} PRIVATE /WX)
  else()
    target_compile_options(${target} PRIVATE -Wall -Wextra -Wpedantic -Werror)
    if(EMSCRIPTEN)
      # The code leaves trailing fields of designated initializers to their defaults on purpose.
      target_compile_options(${target} PRIVATE -Wno-missing-designated-field-initializers)
    endif()
  endif()
endfunction()

list(APPEND CMAKE_MODULE_PATH "${CMAKE_SOURCE_DIR}/cmake")
include(Deps)

# The JS engine the executables link (D-11, D-26): V8 everywhere, or JavaScriptCore on macOS only (M3b). A JavaScriptCore
# build does not download V8. The other backend's library is still built when it can be, so lint sees every file.
set(SCX_JS_BACKEND "v8" CACHE STRING "JS engine linked into the executables: v8 or jsc (jsc is macOS only)")
set_property(CACHE SCX_JS_BACKEND PROPERTY STRINGS v8 jsc)
if(NOT SCX_JS_BACKEND STREQUAL "v8" AND NOT SCX_JS_BACKEND STREQUAL "jsc")
  message(FATAL_ERROR "SCX_JS_BACKEND must be v8 or jsc, got '${SCX_JS_BACKEND}'")
endif()
if(SCX_JS_BACKEND STREQUAL "jsc" AND NOT APPLE)
  message(FATAL_ERROR "SCX_JS_BACKEND=jsc needs the system JavaScriptCore framework, which only macOS has (D-26). Windows uses V8.")
endif()

add_subdirectory(third_party)

# Planted bugs (D-63): faults the tear rules are seen to catch, chosen at run time by SCX_PLANT_BUG. Debug and sanitizer
# presets turn this on; a release build never has them (the preset check in tools/lint/build-flags.ts and this error).
option(SCX_PLANTED_BUGS "Compile the planted faults tear's rules are tested against (debug and sanitizer presets only)" OFF)
if(SCX_PLANTED_BUGS)
  if(CMAKE_BUILD_TYPE MATCHES "^(Release|RelWithDebInfo|MinSizeRel)$")
    message(FATAL_ERROR "SCX_PLANTED_BUGS is on in a ${CMAKE_BUILD_TYPE} build. Planted bugs are for debug and sanitizer presets only (D-63).")
  endif()
  add_compile_definitions(SCX_PLANTED_BUGS=1)
endif()

# macOS executables export only main. The V8 executables otherwise export about 47,000 symbols, and dyld spends about 25 ms
# on that export trie and its weak binds at every launch (D-58). Nothing looks symbols up in the executable by name. Set after
# third_party so only our own executables take it; CMAKE_EXE_LINKER_FLAGS never reaches libraries.
if(APPLE)
  string(APPEND CMAKE_EXE_LINKER_FLAGS " -Wl,-exported_symbols_list,${CMAKE_SOURCE_DIR}/cmake/macos-exports.txt")
endif()
add_subdirectory(engine/core)
add_subdirectory(engine/platform)
add_subdirectory(engine/text)
add_subdirectory(engine/edit)

# The browser build (D-09): the engine library without the native window, the JS engines and the examples.
# The page's JS plays the part of the JS engine, so only the tree, text, GPU and the wasm exports are built.
if(EMSCRIPTEN)
  add_subdirectory(engine/gpu)
  add_subdirectory(engine/tree)
  add_subdirectory(engine/scx)
  add_subdirectory(engine/wasm)
  return()
endif()

add_subdirectory(engine/image)
add_subdirectory(examples/smoke)

# Dawn, the window layer for the host platform, and the window example. Each platform layer defines
# scx::native_platform, which the example links.
if(WIN32)
  set(SCX_PLATFORM_DIR engine/platform-win)
elseif(APPLE)
  set(SCX_PLATFORM_DIR engine/platform-mac)
else()
  message(FATAL_ERROR "scx builds on Windows and macOS only (D-04). Linux comes later.")
endif()

add_subdirectory(engine/gpu)
add_subdirectory(engine/tree)
add_subdirectory(engine/scx)
add_subdirectory(engine/headless)
add_subdirectory(engine/text-lab-cli)
add_subdirectory(engine/edit-cli)
add_subdirectory(engine/js)
add_subdirectory(engine/runtime)
add_subdirectory(engine/js-host)
add_subdirectory(engine/services)
if(SCX_JS_BACKEND STREQUAL "v8")
  add_subdirectory(engine/js-v8)
  add_library(scx-js-backend INTERFACE)
  target_link_libraries(scx-js-backend INTERFACE scx::js_v8)
endif()
if(APPLE)
  add_subdirectory(engine/js-jsc)
  if(SCX_JS_BACKEND STREQUAL "jsc")
    add_library(scx-js-backend INTERFACE)
    target_link_libraries(scx-js-backend INTERFACE scx::js_jsc)
  endif()
endif()
add_library(scx::js_backend ALIAS scx-js-backend)
add_subdirectory(engine/js-run)
add_subdirectory(engine/scx-app)
add_subdirectory(engine/services/lab)
add_subdirectory(engine/services/model)
add_subdirectory(engine/scx-gen)
add_subdirectory(apps/scx-launch/services)
add_subdirectory(apps/scx-launch/services/lab)
add_subdirectory(${SCX_PLATFORM_DIR})
include(cmake/SolidApp.cmake)
add_subdirectory(examples/hello)
add_subdirectory(examples/cards)
add_subdirectory(examples/bench-static)
add_subdirectory(examples/paint-lab)
add_subdirectory(examples/reconcile-lab)
add_subdirectory(examples/shorthand-lab)
add_subdirectory(examples/stress-daw)
if(APPLE)
  add_subdirectory(tools/bench/darwin)
endif()
