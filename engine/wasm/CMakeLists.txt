# scx-wasm: the engine in the browser (D-09). The same Document, FontEngine, FrameRenderer and
# Renderer as the native examples, built by Emscripten against emdawnwebgpu (the browser's WebGPU
# behind webgpu.h) and driven by JS through the functions in src/exports_wasm.cc.
add_library(scx-wasm-engine STATIC src/web_engine_wasm.cc)
target_include_directories(scx-wasm-engine PUBLIC include)
target_link_libraries(scx-wasm-engine PUBLIC scx::core scx::tree scx::text scx::gpu scx::headless scx::platform)
target_compile_features(scx-wasm-engine PUBLIC cxx_std_23)
scx_target_defaults(scx-wasm-engine)

set(SCX_WASM_EXPORTS
  _malloc _free
  _scx_add_font _scx_create _scx_error _scx_protocol_version
  _scx_ops_ptr _scx_ops_words _scx_strings_ptr _scx_strings_bytes _scx_scratch_ptr
  _scx_flush_chunk _scx_apply _scx_apply_reason _scx_apply_detail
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
