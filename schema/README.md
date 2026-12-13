# schema

The one source of truth for the op buffer and the element props (plan section 2). Two JSON files are generated into C++, TypeScript and a JSON Schema for the tree dump; the generated files are checked in.

| File | What it holds |
| --- | --- |
| `props.json` | Element types, enums, and every prop: id, kind (`f32`, `u32`, `enum`, `color`, `str`), whether it affects layout, range, default, and an optional `group`. Props in one group set a single underlying value, so setting `width` removes `width_percent` (last write wins). |
| `ops.json` | Magic, protocol version, header size, limits, the 17 ops with typed arguments, the event bits and the commands. |
| `instance.json` | The two GPU instance layouts (`PaintInstance`, `GlyphInstance`) and the instance flags, field by field in order. `tools/schema/instance.ts` generates `engine/gpu/include/scx/gpu/instance.h` (the C++ structs with `static_assert`s on size and every offset, the vertex attribute tables, the strides) and the WGSL structs the shaders include, so the CPU and the shader share one description (engine/gpu README, Phase 1 M2). |
| `generated/schema.ts` | Generated TS constants and tables (`Opcode`, `Prop`, `ENUMS`, `OPS`, ...). The M3 writer and `@scx/tokens` import it. |
| `generated/tree-dump.schema.json` | Generated JSON Schema (draft 2020-12) of the tree dump that `--tree` writes (`tools/schema/tree-dump.ts`). `tools/e2e/hello.test.ts` validates real dumps against it with Ajv, and checks that six broken dumps are refused. |

The C++ side is `engine/tree/include/scx/tree/schema.h`, generated next to the code that includes it.

```
bun run schema         # regenerate both files
bun run schema:check   # exit 1 when either file differs from what the generator makes
```

The generator is `tools/schema/generate.ts`. It formats the C++ with the pinned clang-format, so the checked-in header is exactly what lint expects, and it needs `clang-format` (`PATH` or `SCX_LLVM_BIN`). `SCX_SCHEMA_ROOT` points it at another copy of the schema, which `tools/e2e/schema.test.ts` uses. CI runs `schema:check` on both operating systems.

To add a prop: add it to `props.json` with the next free id (ids are never reused or renumbered, because JS and C++ must agree), run `bun run schema`, and handle it in `engine/tree/src/layout.cc` or `paint.cc`. The decoder validates it from the table with no change.
