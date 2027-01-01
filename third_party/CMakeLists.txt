# Third-party code: built from the pinned sources in deps.lock.json, kept out of our warnings-as-errors,
# clang-tidy and clang-format (the directory is skipped by tools/lint/files.ts, and its headers are SYSTEM).
#
# Targets:
#   scx::dawn       Dawn's C API (webgpu.h) with the prebuilt static library for this platform
#   scx::v8         V8's C++ API with the prebuilt v8_monolith for this platform (D-28, D-29)
#   scx::freetype   FreeType 2, built from source
#   scx::harfbuzz   HarfBuzz, built from source as one translation unit (no FreeType glue)
#   scx::sheenbidi  SheenBidi, the Unicode bidirectional algorithm (UAX #9), built from a modified source: patches/sheenbidi-l1-reset.patch
#   scx::libunibreak  libunibreak, line, word and grapheme breaks (UAX #14, UAX #29), built from source
#   scx::stb_image_write  stb_image_write.h with its implementation compiled once
#   scx::yoga       Yoga flexbox layout, built from a modified source: patches/yoga-exact-cache.patch (D-67)

# Cleared so the project's /W4 does not apply to code we do not own.
set_directory_properties(PROPERTIES COMPILE_OPTIONS "")
# Yoga's layout math feeds the cross-OS tree dump, so it must not fuse either (D-58). MSVC has no such flag and does not fuse.
if(NOT MSVC)
  add_compile_options(-ffp-contract=off)
endif()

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

if(EMSCRIPTEN)
  # emdawnwebgpu: the browser's WebGPU behind webgpu.h, from the same Dawn release as the native pin.
  # The port is a Python file Emscripten reads at compile and link time; scx-wasm repeats the flag at link.
  scx_dependency(emdawnwebgpu)
  set(SCX_EMDAWN_PORT "--use-port=${scx_emdawnwebgpu_SOURCE_DIR}/emdawnwebgpu.port.py" CACHE INTERNAL "")
  add_library(scx-dawn INTERFACE)
  # The dependency scanner (emscan-deps) does not read --use-port, so the header's directory is also named.
  target_include_directories(scx-dawn SYSTEM INTERFACE "${scx_emdawnwebgpu_SOURCE_DIR}/webgpu/include")
  target_compile_options(scx-dawn INTERFACE "${SCX_EMDAWN_PORT}")
  target_link_options(scx-dawn INTERFACE "${SCX_EMDAWN_PORT}")
  add_library(scx::dawn ALIAS scx-dawn)
endif()

if(SCX_JS_BACKEND STREQUAL "v8" AND NOT EMSCRIPTEN)
  # V8: the monolith from this repository's release (D-28). The two defines are part of V8's ABI for the build in
  # args.gn (pointer compression in the shared cage, D-29); an embedder that leaves them out reads objects at the
  # wrong offsets. Only scx-js-v8 links this target, and the headers are SYSTEM so they stay out of our warnings.
  if(WIN32)
    scx_dependency(v8_windows_x64)
    set(SCX_V8_ROOT "${scx_v8_windows_x64_SOURCE_DIR}")
    set(SCX_V8_LIBRARY "${SCX_V8_ROOT}/lib/v8_monolith.lib")

    # V8 and Dawn both carry Abseil's cctz zone_info_source object, and linking both gives LNK2005 for
    # two symbols (ZoneInfoSource's destructor and Version). Both come from the same Abseil class with
    # the same layout, so one copy is enough. Linking with /FORCE:MULTIPLE would hide every future
    # duplicate too, so instead this one member is removed from a copy of V8's library (the pinned
    # archive stays untouched), and any other duplicate still fails the link.
    set(SCX_V8_DUPLICATE_MEMBER
      "obj/third_party/abseil-cpp/absl/time/internal/cctz/time_zone/zone_info_source.obj")
    set(SCX_V8_TRIMMED "${CMAKE_BINARY_DIR}/third_party/v8_monolith_trimmed.lib")

    if(NOT EXISTS "${SCX_V8_TRIMMED}" OR "${SCX_V8_LIBRARY}" IS_NEWER_THAN "${SCX_V8_TRIMMED}")
      file(MAKE_DIRECTORY "${CMAKE_BINARY_DIR}/third_party")
      execute_process(
        COMMAND "${CMAKE_AR}" /nologo "/REMOVE:${SCX_V8_DUPLICATE_MEMBER}"
                "/OUT:${SCX_V8_TRIMMED}" "${SCX_V8_LIBRARY}"
        RESULT_VARIABLE scx_v8_trim_result
        OUTPUT_VARIABLE scx_v8_trim_output
        ERROR_VARIABLE scx_v8_trim_output)

      if(NOT scx_v8_trim_result EQUAL 0 OR NOT EXISTS "${SCX_V8_TRIMMED}")
        message(FATAL_ERROR "Removing ${SCX_V8_DUPLICATE_MEMBER} from v8_monolith.lib failed: ${scx_v8_trim_output}")
      endif()
    endif()

    set(SCX_V8_LIBRARY "${SCX_V8_TRIMMED}")
    set(SCX_V8_SYSTEM_LIBS "winmm;dbghelp;shlwapi;ws2_32;advapi32;user32;ole32;bcrypt")
  elseif(APPLE)
    scx_dependency(v8_macos_arm64)
    set(SCX_V8_ROOT "${scx_v8_macos_arm64_SOURCE_DIR}")
    set(SCX_V8_LIBRARY "${SCX_V8_ROOT}/lib/libv8_monolith.a")
    set(SCX_V8_SYSTEM_LIBS "")
  endif()
  add_library(scx-v8 STATIC IMPORTED GLOBAL)
  set_target_properties(scx-v8 PROPERTIES
    IMPORTED_LOCATION "${SCX_V8_LIBRARY}"
    INTERFACE_INCLUDE_DIRECTORIES "${SCX_V8_ROOT}/include"
    INTERFACE_SYSTEM_INCLUDE_DIRECTORIES "${SCX_V8_ROOT}/include"
    INTERFACE_COMPILE_DEFINITIONS "V8_COMPRESS_POINTERS;V8_COMPRESS_POINTERS_IN_SHARED_CAGE"
    INTERFACE_LINK_LIBRARIES "${SCX_V8_SYSTEM_LIBS}")
  add_library(scx::v8 ALIAS scx-v8)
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

# SheenBidi: Source/SheenBidi.c includes every other source file when SB_CONFIG_UNITY is set, the build its README gives.
scx_dependency(sheenbidi)
add_library(scx-sheenbidi STATIC "${scx_sheenbidi_SOURCE_DIR}/Source/SheenBidi.c")
target_include_directories(scx-sheenbidi SYSTEM PUBLIC "${scx_sheenbidi_SOURCE_DIR}/Headers" PRIVATE "${scx_sheenbidi_SOURCE_DIR}/Source")
target_compile_definitions(scx-sheenbidi PRIVATE SB_CONFIG_UNITY)
add_library(scx::sheenbidi ALIAS scx-sheenbidi)

# libunibreak: the sources of its own makefile (src/Makefile.am). The other .c files of src/ are tables these include.
scx_dependency(libunibreak)
set(SCX_UNIBREAK_SOURCES unibreakbase unibreakdef linebreak linebreakdata linebreakdef eastasianwidthdef emojidef graphemebreak wordbreak)
list(TRANSFORM SCX_UNIBREAK_SOURCES PREPEND "${scx_libunibreak_SOURCE_DIR}/src/")
list(TRANSFORM SCX_UNIBREAK_SOURCES APPEND ".c")
add_library(scx-libunibreak STATIC ${SCX_UNIBREAK_SOURCES})
target_include_directories(scx-libunibreak SYSTEM PUBLIC "${scx_libunibreak_SOURCE_DIR}/src")
add_library(scx::libunibreak ALIAS scx-libunibreak)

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
