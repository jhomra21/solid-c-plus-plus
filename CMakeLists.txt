cmake_minimum_required(VERSION 3.28)

project(scx LANGUAGES CXX)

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
endif()

# Warnings become errors for our own targets only, never for third-party code.
function(scx_target_defaults target)
  if(MSVC)
    target_compile_options(${target} PRIVATE /WX)
  else()
    target_compile_options(${target} PRIVATE -Wall -Wextra -Wpedantic -Werror)
  endif()
endfunction()

list(APPEND CMAKE_MODULE_PATH "${CMAKE_SOURCE_DIR}/cmake")
include(Deps)

add_subdirectory(third_party)
add_subdirectory(engine/core)
add_subdirectory(engine/image)
add_subdirectory(engine/platform)
add_subdirectory(engine/text)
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
add_subdirectory(engine/headless)
add_subdirectory(engine/js)
add_subdirectory(engine/js-host)
add_subdirectory(engine/js-v8)
add_subdirectory(engine/js-app)
add_subdirectory(${SCX_PLATFORM_DIR})
add_subdirectory(examples/hello-window)
add_subdirectory(examples/hello-tree)
add_subdirectory(examples/rune-hello)
add_subdirectory(examples/hello-solid)
add_subdirectory(examples/rune-hello-solid)
