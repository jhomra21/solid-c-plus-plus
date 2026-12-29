add_library(scx-tree STATIC
  src/node_id.cc src/reason.cc src/op_buffer.cc src/op_writer.cc src/schema_info.cc
  src/tree.cc src/decoder.cc src/layout.cc src/visit_order.cc src/document.cc src/dump.cc src/paint.cc src/builder.cc
  src/transform.cc src/hit_test.cc src/event_buffer.cc src/pointer_router.cc src/query.cc src/reconcile.cc src/damage.cc src/bounds.cc src/batch.cc src/retained_paint.cc src/draw_items.cc src/dirty_runs.cc src/damage_check.cc src/tree_check.cc)
add_library(scx::tree ALIAS scx-tree)
target_include_directories(scx-tree PUBLIC include)
target_link_libraries(scx-tree PUBLIC scx::core scx::text scx::gpu PRIVATE scx::yoga)
target_compile_features(scx-tree PUBLIC cxx_std_23)
scx_target_defaults(scx-tree)
