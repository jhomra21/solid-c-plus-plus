cmake_minimum_required(VERSION 3.28)

project(scx LANGUAGES CXX)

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

# Dawn, the Win32 layer and the window example. The macOS worker adds its Dawn pin and Cocoa layer here.
if(WIN32)
  add_subdirectory(engine/gpu)
  add_subdirectory(engine/platform-win)
  add_subdirectory(examples/hello-window)
endif()
