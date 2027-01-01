add_library(scx-text STATIC src/font_engine.cc src/atlas.cc src/text_cache.cc src/paragraph.cc
  src/layout_cache.cc src/line_break.cc src/shape.cc src/itemize.cc src/bidi.cc src/caret.cc
  src/segment.cc src/unicode.cc)
add_library(scx::text ALIAS scx-text)
target_include_directories(scx-text PUBLIC include)
target_link_libraries(scx-text PUBLIC scx::core PRIVATE scx::freetype scx::harfbuzz scx::sheenbidi scx::libunibreak)
target_compile_features(scx-text PUBLIC cxx_std_23)
scx_target_defaults(scx-text)
