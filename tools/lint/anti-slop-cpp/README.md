# anti-slop-cpp

C++ rules that carry the intent of the JS rules in `tools/oxlint/anti-slop/` (and Oxlint's `eslint/complexity` and `oxc/no-accumulating-spread`). They are written in TypeScript, run by Bun, and parse C++ with tree-sitter-cpp through `@ast-grep/napi` and `@ast-grep/lang-cpp`.

```sh
bun tools/lint/anti-slop-cpp/cli.ts [--fix] [--rule <name>]... <files...>
```

Output is `path:line:col  anti-slop-cpp(rule-name): message`. The exit code is 1 when anything is reported, 2 for a usage error. `--fix` applies whitespace-only fixes (only `require-readable-spacing` has any), then reports what is left. `--rule` limits the run to named rules. Normally you run it through `bun run lint` or `bun run lint:cpp`.

Objective-C and Objective-C++ (`.m`, `.mm`) are not parsed by tree-sitter-cpp, so the CLI skips them. clang-format and clang-tidy still cover them.

## Rules

| Rule | What it reports |
| --- | --- |
| `complexity` | Cyclomatic complexity above 10, "modified" variant. |
| `require-readable-spacing` | A missing blank line between statements (fixable). |
| `require-safety-comment-for-cast` | A cast that needs a `SAFETY:` comment and has none. |
| `no-chained-casts` | A named cast whose operand is directly another named cast. |
| `no-unknown-types` | `void*` or `std::any` as a parameter, return type, alias target or map value. |
| `no-runtime-type-inspection` | `typeid` and `dynamic_cast`. |
| `no-accumulate-copy` | `std::accumulate` or `std::reduce` started from a container or string. |
| `no-mocking-framework` | gmock includes and mock macros. |
| `no-inline-assembly` | Inline assembly anywhere, and intrinsic headers outside `engine/simd/` (D-58 B). |
| `require-perf-comment-for-hot-path-types` | `std::list`, `map`, `set`, `function`, `shared_ptr` in a hot-path file with no `PERF:` comment (D-58 E). |
| `require-perf-comment-for-branch-hint` | `[[likely]]`, `[[unlikely]]`, `__builtin_expect` with no `PERF:` comment that cites a profile (D-58 G). |
| `restrict-concurrency-primitives` | A thread, atomic or lock in a file that is not on the allow-list (D-58 H). |
| `restrict-layer-includes` | In `engine/edit/`, an include of anything but the standard library, its own headers, `scx/core/` and three headers of `scx/text/` (`PURE_LAYERS`). The tree, platform and GPU layers are above it. It reads the include lines of the file itself; what those headers include is not followed. |
| `require-size-static-assert` | A struct in `engine/gpu/include/` with no `static_assert(sizeof(...) == N)` (D-58 D). |

### complexity

Each function, method, constructor, destructor, operator and lambda is scored on its own, starting at 1. A nested lambda or local class method is not added to its parent. Each of these adds 1: `if` (including each `else if`), `for`, range-`for`, `while`, `do`, `catch`, `?:`, `&&`, `||`, and the `and` and `or` tokens. A whole `switch` adds exactly 1. `case`, `default`, `goto`, `else` and default arguments add nothing. The constructor initializer list counts, because it is part of the body.

Only the body and the initializer list are scored, so an expression in a default argument is not part of any function's score.

### require-readable-spacing

Statements are the children of a translation unit, a namespace body, a block, a `case` body, or a preprocessor `#if` branch. A blank line anywhere between two statements counts, including between a comment and the statement it documents. A comment on its own line belongs to the statement below it. A comment at the end of a line belongs to the statement on that line. `--fix` inserts the blank line above the leading comment and below any trailing comment.

At top level, every pair needs a blank line, except consecutive `#include` lines, consecutive `using` declarations or aliases, consecutive function declarations without a body, and consecutive single-line variable declarations.

Inside blocks, a blank line is required before and after a function or class-like definition (`class`, `struct`, `union`, `enum`), before and after a multi-line declaration (this covers a declaration that holds a multi-line lambda), before `return`, `if`, `switch`, `try`, `for`, `while` and `do`, and after any statement that ends with the `}` of a block. The same exceptions apply. A single-line declaration that has its own leading comment starts a new group.

Where this differs from the JS rule, on purpose:

- Containers written on a single line, such as `int f() { int x = 1; return x; }`, are skipped.
- `case` and `default` labels are not paired with each other. The statements under each label are checked.
- Class, struct and enum bodies are not checked.
- Consecutive single-line variable declarations may be grouped at top level, as in the JS rule. The task text lists only includes, `using` and prototypes there.

clang-format does not fight this rule: after `--fix` and `clang-format -i`, a second run reports nothing and changes nothing. A test covers it.

### require-safety-comment-for-cast

`reinterpret_cast` and `const_cast` always need a comment with `SAFETY:` followed by a justification. `static_cast` needs one when its target type is a pointer or reference. The comment must be on its own line above the statement that contains the cast, or on the same line as the cast. A word before the marker (`UNSAFETY:`) does not count, and neither does an empty justification. Like the JS rule, blank lines between the comment and the statement are allowed, and one comment covers every cast in that statement. `static_cast` to a type alias that hides a pointer is not seen. `dynamic_cast` belongs to `no-runtime-type-inspection`.

### no-chained-casts

Reports the outermost named cast (`static_cast`, `const_cast`, `reinterpret_cast`, `dynamic_cast`) of a chain whose operand is directly another named cast, through any parentheses. A cast inside a call argument or a larger expression is not a chain. C-style casts are left to clang-tidy.

### no-unknown-types

Flags `void*` (any `const` or `volatile`, any depth) and `std::any` as a function parameter type, a function return type (leading or trailing), the target of `using` or `typedef`, and the mapped type of `std::map`, `std::unordered_map` and `std::flat_map`. The message names the position. `void*` inside a template argument (`std::vector<void*>`) or as a map key is allowed. A callback type such as `std::function<void(void*)>` is flagged, because its parameter is a parameter. Variables and members of type `void*` are not flagged. The replaceable global `operator new`, `operator new[]`, `operator delete` and `operator delete[]` are not flagged either: the standard fixes their `void*` signatures (`examples/stress-daw/alloc/alloc_counter.cc` replaces them).

### no-runtime-type-inspection

Every `typeid` expression and every `dynamic_cast`.

### no-accumulate-copy

`std::accumulate` or `std::reduce` whose initial value is built in the call: a string literal, or a construction of a standard string or container such as `std::string{}`, `std::vector<int>()` or `std::map<K, V>{}`. For `std::reduce` an execution policy as the first argument is skipped. This is syntactic and incomplete: an accumulator held in a variable, a type alias, a user-defined container, or a copy made inside the binary operation is not seen.

### no-mocking-framework

`#include` of `gmock/...`, and the identifiers `MOCK_METHOD`, `MOCK_METHODn`, `MOCK_CONST_METHOD*`, `EXPECT_CALL` and `ON_CALL`. Comments and strings are ignored.

### The D-58 performance rules

Five rules for D-58 (rules B, D, E, G and H; rule C is the `build-flags` step, see [tools/lint/README.md](../README.md#performance-rules-d-58)). They scan the text of the file with comments, strings and character literals blanked, so a name in a comment or a string is never a use. Each rule says its fix in its message.

- **`no-inline-assembly`.** `asm`, `__asm`, `__asm__` and `_asm`, as a statement or a Microsoft `__asm { }` block, in any file. An assembler label (`void f() __asm__("_name");`, a declaration that renames a symbol and runs no code) is allowed; `engine/js-jsc/src/jsc_runtime_mac.cc` has one. Includes of the x86 `*intrin.h` family (`immintrin.h`, `xmmintrin.h`, `avx2intrin.h`, `intrin.h`), `arm_*.h` (`arm_neon.h`, `arm_sve.h`), `wasm_simd128.h` and `altivec.h` are reported unless the path is under `engine/simd/`. Assembly is banned under `engine/simd/` too; only the headers are allowed there. A compiler built-in used without its header is not seen.
- **`require-perf-comment-for-hot-path-types`.** In the files of `HOT_PATH_FILES` (in the rule's source): the layout, decoder, document (op apply), op buffer, paint and tree files, the renderer, frame slots and pipelines, and the font engine, text cache and atlas. Each `std::list`, `std::map`, `std::set`, `std::function`, `std::shared_ptr`, `std::make_shared` and `std::allocate_shared` needs `PERF:` and a reason, in a comment on the same line or in the unbroken run of comment lines directly above it (a blank line or code ends the run). `std::unordered_map` and `std::unique_ptr` are not reported. A type alias that carries the comment covers the uses of the alias, which is the way to justify a name used many times. Add a new hot-path file to the list.
- **`require-perf-comment-for-branch-hint`.** `[[likely]]`, `[[unlikely]]` (also `[[gnu::likely]]` and `[[clang::unlikely]]`), `__builtin_expect`, `__builtin_expect_with_probability` and `__builtin_unpredictable`. The `PERF:` comment, placed as above, must contain the word "profile" or a path under `artifacts/`.
- **`restrict-concurrency-primitives`.** `std::thread`, `jthread`, `async`, `atomic` (and `atomic_flag`, `atomic_ref`, the fences), the mutex family, `condition_variable`, semaphores, `latch` and `barrier` are reported in any file that is not in `CONCURRENCY_ALLOW_LIST`. Each entry there names the decision that allowed it. Adding a file takes a decision in `docs/decisions.md` first. Locks like `std::scoped_lock` and `std::this_thread` are not listed: they need a mutex or are not a new thread. Platform calls (`pthread_create`, `CreateThread`, `dispatch_async`) are not seen; no file uses them today.
- **`require-size-static-assert`.** In files under `engine/gpu/include/`, each `struct` that has a body needs `static_assert(sizeof(Name) == N)` in the same file (the name may be qualified). A struct is not asked for one when a field has a type whose size differs between Windows, macOS and WebAssembly: a library type other than the fixed-width integers (`std::string`, `std::vector`), a pointer or reference, `size_t`, `long`, `wchar_t`, or `auto`. `class` is not checked. A struct with such a field and no static_assert today: `Scene`, `AdapterInfo`, `Image`.

## JS rule to C++ mapping

| JS rule | C++ rule or check |
| --- | --- |
| `eslint/complexity` (max 10, "modified") | `complexity`. `readability-function-cognitive-complexity` is switched off in `.clang-tidy`. |
| `oxc/no-accumulating-spread` | `no-accumulate-copy`, plus clang-tidy `performance-*` (for example `performance-inefficient-vector-operation`). |
| `anti-slop/no-reduce-accumulator-copy` | `no-accumulate-copy` |
| `anti-slop/no-chained-type-assertions` | `no-chained-casts` |
| `anti-slop/no-widen-then-assert` | `no-chained-casts` covers `static_cast<T*>(static_cast<void*>(p))`. C-style casts: clang-tidy `google-readability-casting` and `cppcoreguidelines-pro-type-cstyle-cast`. |
| `anti-slop/require-safety-comment-for-type-assertion` | `require-safety-comment-for-cast`. `cppcoreguidelines-pro-type-reinterpret-cast` and `-const-cast` are switched off in `.clang-tidy` because of it. |
| `anti-slop/no-runtime-typeof` | `no-runtime-type-inspection` |
| `anti-slop/no-unknown-parameters`, `no-unknown-returns`, `no-unknown-type-aliases`, `no-unsafe-dictionary-type` | `no-unknown-types` |
| `anti-slop/no-module-mocking` | `no-mocking-framework` |
| `anti-slop/require-readable-spacing` | `require-readable-spacing`. In-line layout is clang-format. |

## Not ported

C++ has no equivalent, so these JS rules have no C++ rule: `no-reflect-apply`, `no-reflect-get`, `no-array-filter-map`, `no-conditional-empty-object-spread`, `no-known-value-widening`, `no-object-parameters`, `no-shape-in-symbol-names`.

## Tests

`bun run test:lint-rules` runs the real CLI as a subprocess on the fixtures and compares its output exactly. Each rule has a directory under `fixtures/` with C++ inputs and an `expected.txt`. The fixtures were written first and cover the false positives as well: nested lambdas, `else if` chains, macros, templates, comments between statements, a `switch` with 15 cases, chained and parenthesized casts, and `void*` inside templates. For the spacing rule there is also an expected `--fix` result (`input.fixed.cpp`), a check that a second `--fix` changes nothing, and the clang-format round trip. `fixtures/` is excluded from the lint run. The D-58 rules depend on the path of the file, so their fixtures are small trees (`fixtures/<rule>/engine/gpu/src/renderer.cc`) and the test runs the CLI inside the rule's directory, where a path like `engine/tree/src/layout.cc` is the repository-relative one.
