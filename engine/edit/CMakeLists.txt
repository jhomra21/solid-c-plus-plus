# scx-edit: the text, selection, composition and undo history of a text field. scx-text is its only dependency, for
# segment.h and the Caret of paragraph.h; scx-core comes with it. The lint rule restrict-layer-includes keeps it so.
add_library(scx-edit STATIC src/edit_state.cc src/history.cc src/bindings.cc src/clean.cc)
add_library(scx::edit ALIAS scx-edit)
target_include_directories(scx-edit PUBLIC include)
target_link_libraries(scx-edit PUBLIC scx::text)
target_compile_features(scx-edit PUBLIC cxx_std_23)
scx_target_defaults(scx-edit)
