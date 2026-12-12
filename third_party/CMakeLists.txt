# Third-party code: built from the pinned sources in deps.lock.json, kept out of our warnings-as-errors,
# clang-tidy and clang-format (the directory is skipped by tools/lint/files.ts, and its headers are SYSTEM).
#
# Targets:
#   scx::dawn       Dawn's C API (webgpu.h) with the prebuilt static library for this platform
#   scx::freetype   FreeType 2, built from source
#   scx::harfbuzz   HarfBuzz, built from source as one translation unit (no FreeType glue)
#   scx::stb_image_write  stb_image_write.h with its implementation compiled once
#   scx::yoga       Yoga flexbox layout, built from source

# Cleared so the project's /W4 does not apply to code we do not own.
set_directory_properties(PROPERTIES COMPILE_OPTIONS "")

function(scx_system_interface target source_dir)
  add_library(${target} INTERFACE)
  target_include_directories(${target} SYSTEM INTERFACE "${source_dir}")
endfunction()

# Dawn: the prebuilt static library for the host platform (D-30).
if(WIN32)
  scx_dependency(dawn_windows_x64)
  add_library(scx-dawn STATIC IMPORTED GLOBAL)
  set_target_properties(scx-dawn PROPERTIES
    IMPORTED_LOCATION "${scx_dawn_windows_x64_SOURCE_DIR}/lib/webgpu_dawn.lib"
    INTERFACE_INCLUDE_DIRECTORIES "${scx_dawn_windows_x64_SOURCE_DIR}/include"
    INTERFACE_SYSTEM_INCLUDE_DIRECTORIES "${scx_dawn_windows_x64_SOURCE_DIR}/include"
    INTERFACE_LINK_LIBRARIES "user32;dxguid;onecore_apiset;ole32;oleaut32;uuid;advapi32;dbghelp")
  add_library(scx::dawn ALIAS scx-dawn)
elseif(APPLE)
  scx_dependency(dawn_macos_arm64)
  add_library(scx-dawn STATIC IMPORTED GLOBAL)
  set_target_properties(scx-dawn PROPERTIES
    IMPORTED_LOCATION "${scx_dawn_macos_arm64_SOURCE_DIR}/lib/libwebgpu_dawn.a"
    INTERFACE_INCLUDE_DIRECTORIES "${scx_dawn_macos_arm64_SOURCE_DIR}/include"
    INTERFACE_SYSTEM_INCLUDE_DIRECTORIES "${scx_dawn_macos_arm64_SOURCE_DIR}/include"
    INTERFACE_LINK_LIBRARIES "-framework Foundation;-framework CoreFoundation;-framework IOSurface;-framework QuartzCore;-framework Cocoa;-framework IOKit;-framework Metal")
  add_library(scx::dawn ALIAS scx-dawn)
endif()

# FreeType: no optional codecs, so the build needs nothing but the source tarball.
scx_dependency(freetype)
set(FT_DISABLE_ZLIB ON CACHE BOOL "" FORCE)
set(FT_DISABLE_BZIP2 ON CACHE BOOL "" FORCE)
set(FT_DISABLE_PNG ON CACHE BOOL "" FORCE)
set(FT_DISABLE_HARFBUZZ ON CACHE BOOL "" FORCE)
set(FT_DISABLE_BROTLI ON CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
add_subdirectory("${scx_freetype_SOURCE_DIR}" "${CMAKE_BINARY_DIR}/third_party/freetype" EXCLUDE_FROM_ALL)
add_library(scx-freetype INTERFACE)
target_link_libraries(scx-freetype INTERFACE freetype)
target_include_directories(scx-freetype SYSTEM INTERFACE "${scx_freetype_SOURCE_DIR}/include")
add_library(scx::freetype ALIAS scx-freetype)

# HarfBuzz: src/harfbuzz.cc includes every core source file, the build the HarfBuzz docs recommend for embedding.
scx_dependency(harfbuzz)
add_library(scx-harfbuzz STATIC "${scx_harfbuzz_SOURCE_DIR}/src/harfbuzz.cc")
target_include_directories(scx-harfbuzz SYSTEM PUBLIC "${scx_harfbuzz_SOURCE_DIR}/src")
target_compile_features(scx-harfbuzz PUBLIC cxx_std_17)
if(MSVC)
  target_compile_options(scx-harfbuzz PRIVATE /bigobj)
endif()
add_library(scx::harfbuzz ALIAS scx-harfbuzz)

# stb: a generated one-line translation unit holds the implementation.
scx_dependency(stb)
file(WRITE "${CMAKE_BINARY_DIR}/third_party/stb_image_write_impl.cc" "#define STBIW_WINDOWS_UTF8\n#define STB_IMAGE_WRITE_IMPLEMENTATION\n#include \"stb_image_write.h\"\n")
add_library(scx-stb-image-write STATIC "${CMAKE_BINARY_DIR}/third_party/stb_image_write_impl.cc")
target_include_directories(scx-stb-image-write SYSTEM PUBLIC "${scx_stb_SOURCE_DIR}")
add_library(scx::stb_image_write ALIAS scx-stb-image-write)

# Yoga: every .cpp under yoga/ is the whole library (its own CMakeLists does the same glob). Its public headers are <yoga/Yoga.h>.
scx_dependency(yoga)
file(GLOB_RECURSE SCX_YOGA_SOURCES CONFIGURE_DEPENDS "${scx_yoga_SOURCE_DIR}/yoga/*.cpp")
add_library(scx-yoga STATIC ${SCX_YOGA_SOURCES})
target_include_directories(scx-yoga SYSTEM PUBLIC "${scx_yoga_SOURCE_DIR}")
target_compile_features(scx-yoga PUBLIC cxx_std_20)
add_library(scx::yoga ALIAS scx-yoga)

# Dawn's D3D12 backend loads dxcompiler.dll, dxil.dll and d3dcompiler_47.dll from the executable's directory
# at run time. They come from the Windows SDK (D-27) and are not pinned by SHA-256.
if(WIN32)
  find_path(SCX_D3D_REDIST_DIR dxcompiler.dll
    PATHS "$ENV{WindowsSdkDir}/Redist/D3D/x64" "C:/Program Files (x86)/Windows Kits/10/Redist/D3D/x64"
    NO_DEFAULT_PATH)
  if(NOT SCX_D3D_REDIST_DIR)
    message(FATAL_ERROR "dxcompiler.dll not found in the Windows SDK's Redist/D3D/x64. Install the Windows 10/11 SDK.")
  endif()
endif()

# The shader compiler Dawn's D3D12 backend uses by default is FXC (d3dcompiler_47.dll), so only that DLL ships.
# Configure with -DSCX_D3D_DXC=ON to also copy dxcompiler.dll and dxil.dll (for SCX_D3D_COMPILER=dxc, +15.8 MB).
option(SCX_D3D_DXC "Ship dxcompiler.dll and dxil.dll next to the executables" OFF)

# Copies the D3D shader compiler DLLs next to a target's executable.
function(scx_copy_d3d_runtime target)
  set(dlls "${SCX_D3D_REDIST_DIR}/d3dcompiler_47.dll")
  if(SCX_D3D_DXC)
    list(APPEND dlls "${SCX_D3D_REDIST_DIR}/dxcompiler.dll" "${SCX_D3D_REDIST_DIR}/dxil.dll")
  endif()
  add_custom_command(TARGET ${target} POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E copy_if_different ${dlls} "$<TARGET_FILE_DIR:${target}>")
endfunction()
