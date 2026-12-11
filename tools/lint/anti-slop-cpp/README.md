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

Flags `void*` (any `const` or `volatile`, any depth) and `std::any` as a function parameter type, a function return type (leading or trailing), the target of `using` or `typedef`, and the mapped type of `std::map`, `std::unordered_map` and `std::flat_map`. The message names the position. `void*` inside a template argument (`std::vector<void*>`) or as a map key is allowed. A callback type such as `std::function<void(void*)>` is flagged, because its parameter is a parameter. Variables and members of type `void*` are not flagged.

### no-runtime-type-inspection

Every `typeid` expression and every `dynamic_cast`.

### no-accumulate-copy

`std::accumulate` or `std::reduce` whose initial value is built in the call: a string literal, or a construction of a standard string or container such as `std::string{}`, `std::vector<int>()` or `std::map<K, V>{}`. For `std::reduce` an execution policy as the first argument is skipped. This is syntactic and incomplete: an accumulator held in a variable, a type alias, a user-defined container, or a copy made inside the binary operation is not seen.

### no-mocking-framework

`#include` of `gmock/...`, and the identifiers `MOCK_METHOD`, `MOCK_METHODn`, `MOCK_CONST_METHOD*`, `EXPECT_CALL` and `ON_CALL`. Comments and strings are ignored.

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

`bun run test:lint-rules` runs the real CLI as a subprocess on the fixtures and compares its output exactly. Each rule has a directory under `fixtures/` with C++ inputs and an `expected.txt`. The fixtures were written first and cover the false positives as well: nested lambdas, `else if` chains, macros, templates, comments between statements, a `switch` with 15 cases, chained and parenthesized casts, and `void*` inside templates. For the spacing rule there is also an expected `--fix` result (`input.fixed.cpp`), a check that a second `--fix` changes nothing, and the clang-format round trip. `fixtures/` is excluded from the lint run.
