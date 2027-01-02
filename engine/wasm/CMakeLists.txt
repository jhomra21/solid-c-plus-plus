# scx-wasm: the engine in the browser (D-09). The same Document, FontEngine, FrameRenderer and
# Renderer as the native examples, built by Emscripten against emdawnwebgpu (the browser's WebGPU
# behind webgpu.h) and driven by JS through the functions in src/exports_wasm.cc.
add_library(scx-wasm-engine STATIC src/web_engine_wasm.cc)
target_include_directories(scx-wasm-engine PUBLIC include)
target_link_libraries(scx-wasm-engine PUBLIC scx::core scx::tree scx::text scx::gpu scx::frame scx::platform scx::script)
target_compile_features(scx-wasm-engine PUBLIC cxx_std_23)
scx_target_defaults(scx-wasm-engine)

set(SCX_WASM_EXPORTS
  _malloc _free
  _scx_add_font _scx_create _scx_error _scx_protocol_version
  _scx_ops_ptr _scx_ops_words _scx_strings_ptr _scx_strings_bytes _scx_scratch_ptr
  _scx_flush_chunk _scx_discard_chunks _scx_apply _scx_apply_reason _scx_apply_detail
  _scx_events_ptr _scx_events_words _scx_events_pending _scx_events_check _scx_events_problem
  _scx_events_clear _scx_events_take_dropped _scx_pointer _scx_hit_test
  _scx_script_load _scx_script_next _scx_script_resume _scx_script_ms _scx_script_path _scx_script_error
  _scx_script_log _scx_script_tree_count _scx_script_tree_path _scx_script_tree_text
  _scx_set_viewport _scx_measure _scx_key_rect _scx_live_set _scx_layout _scx_frame
  _scx_capture_request _scx_capture_ready _scx_capture_ptr _scx_capture_width
  _scx_capture_height _scx_tree_dump _scx_stat _scx_adapter _scx_gpu_error)
list(JOIN SCX_WASM_EXPORTS "," SCX_WASM_EXPORT_LIST)

add_executable(scx-wasm src/exports_wasm.cc)
target_link_libraries(scx-wasm PRIVATE scx-wasm-engine)
scx_target_defaults(scx-wasm)
set_target_properties(scx-wasm PROPERTIES OUTPUT_NAME scx SUFFIX ".js")
target_link_options(scx-wasm PRIVATE
  "${SCX_EMDAWN_PORT}"
  -sMODULARIZE=1
  -sEXPORT_ES6=1
  -sEXPORT_NAME=createScx
  -sENVIRONMENT=web,node
  -sALLOW_MEMORY_GROWTH=1
  -sINITIAL_MEMORY=33554432
  -sSTACK_SIZE=2097152
  "-sEXPORTED_FUNCTIONS=${SCX_WASM_EXPORT_LIST}"
  "-sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPF64,UTF8ToString,stringToUTF8,lengthBytesUTF8")

# scx-ops-fuzz for WebAssembly (Phase 2 M1, D-61): the decoder fuzzer of engine/headless built for Node and Bun, so a 32-bit
# overflow that native 64-bit size_t hides shows up. It is run as `bun build/wasm-release/bin/scx-ops-fuzz.js ...` (tools/e2e/fuzz.test.ts).
# NODERAWFS lets the module read the font from the source tree; a browser build would embed it.
include(${CMAKE_SOURCE_DIR}/engine/headless/fuzz_sources.cmake)
add_executable(scx-ops-fuzz ${SCX_FUZZ_SOURCES})
target_include_directories(scx-ops-fuzz PRIVATE ${CMAKE_SOURCE_DIR}/engine/headless)
target_link_libraries(scx-ops-fuzz PRIVATE scx::core scx::tree scx::text)
target_compile_definitions(scx-ops-fuzz PRIVATE
  SCX_DEFAULT_FONT_PATH="${CMAKE_SOURCE_DIR}/assets/fonts/Inter-Regular.ttf")
scx_target_defaults(scx-ops-fuzz)
set_target_properties(scx-ops-fuzz PROPERTIES SUFFIX ".js")
target_link_options(scx-ops-fuzz PRIVATE
  -sENVIRONMENT=node
  -sNODERAWFS=1
  -sALLOW_MEMORY_GROWTH=1
  -sINITIAL_MEMORY=67108864
  -sSTACK_SIZE=2097152
  -sEXIT_RUNTIME=1)

# scx-text-lab-cli for WebAssembly (Phase 3 M1): the layouts of the same operations, compared with the native ones number by number
# in tools/e2e/text-layout.test.ts.
include(${CMAKE_SOURCE_DIR}/engine/text-lab-cli/sources.cmake)
add_executable(scx-text-lab-cli ${SCX_TEXT_LAB_SOURCES})
target_include_directories(scx-text-lab-cli PRIVATE
  ${CMAKE_SOURCE_DIR}/engine/text-lab-cli ${CMAKE_SOURCE_DIR}/engine/text/src)
target_link_libraries(scx-text-lab-cli PRIVATE scx::core scx::text scx::freetype scx::harfbuzz scx::sheenbidi)
scx_target_defaults(scx-text-lab-cli)
set_target_properties(scx-text-lab-cli PROPERTIES SUFFIX ".js")
target_link_options(scx-text-lab-cli PRIVATE
  -sENVIRONMENT=node
  -sNODERAWFS=1
  -sALLOW_MEMORY_GROWTH=1
  -sINITIAL_MEMORY=67108864
  -sSTACK_SIZE=2097152
  -sEXIT_RUNTIME=1)

# scx-edit-cli for WebAssembly (Phase 3 M7): the same sessions as natively (tools/tear/models/edit.tear.ts).
include(${CMAKE_SOURCE_DIR}/engine/edit-cli/sources.cmake)
add_executable(scx-edit-cli ${SCX_EDIT_CLI_SOURCES})
target_include_directories(scx-edit-cli PRIVATE ${CMAKE_SOURCE_DIR}/engine/edit-cli)
target_link_libraries(scx-edit-cli PRIVATE scx::edit)
scx_target_defaults(scx-edit-cli)
set_target_properties(scx-edit-cli PROPERTIES SUFFIX ".js")
target_link_options(scx-edit-cli PRIVATE
  -sENVIRONMENT=node
  -sNODERAWFS=1
  -sALLOW_MEMORY_GROWTH=1
  -sINITIAL_MEMORY=67108864
  -sSTACK_SIZE=2097152
  -sEXIT_RUNTIME=1)
