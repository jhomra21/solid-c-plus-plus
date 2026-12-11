# Linting

`bun run lint` runs every linter for JS, TS and C++ and exits 1 if any step fails. Every step runs even after an earlier one fails, and a PASS or FAIL summary is printed at the end.

| Command | What it runs |
| --- | --- |
| `bun run lint` | Oxlint, anti-slop-cpp, clang-format `--dry-run --Werror`, clang-tidy |
| `bun run lint:js` | Oxlint only |
| `bun run lint:cpp` | anti-slop-cpp, clang-format, clang-tidy |
| `bun run lint:fix` | `oxlint --fix`, `anti-slop-cpp --fix`, `clang-format -i` |
| `bun run typecheck` | `tsc` over `tools/lint/**/*.ts` |
| `bun run test:lint-rules` | The fixture tests of anti-slop-cpp |

The runner is `tools/lint/run.ts`.

## Tools

| Tool | Version | Config |
| --- | --- | --- |
| Oxlint | 1.97.0 (pinned) | `.oxlintrc.json`, with the anti-slop plugin and `eslint/complexity` (see D-24) |
| anti-slop-cpp | in this repo | [anti-slop-cpp/README.md](anti-slop-cpp/README.md) |
| clang-format | LLVM 23 (23.1.7) | `.clang-format`: Google style, 100 columns, one empty line at most |
| clang-tidy | LLVM 23 (23.1.7) | `.clang-tidy`: the check list, the reason for each disabled check, Google naming |
| @ast-grep/napi and @ast-grep/lang-cpp | 0.51.3 and 0.0.6 | tree-sitter C++ parser for anti-slop-cpp |

## C++ files

The files are the output of `git ls-files -co --exclude-standard` with the extensions `.h .hh .hpp .hxx .c .cc .cpp .cxx .mm .m`. Paths under `node_modules/`, `build/`, `third_party/`, `tools/oxlint/anti-slop/` and `tools/lint/anti-slop-cpp/fixtures/` are skipped. With no C++ files the C++ steps pass and print "no C++ files". anti-slop-cpp skips `.m` and `.mm`; the two LLVM tools do not.

## Environment variables

| Variable | Meaning |
| --- | --- |
| `SCX_COMPILE_DB_DIR` | Directory holding `compile_commands.json` for clang-tidy. Default `build`. |
| `SCX_LLVM_BIN` | Directory holding `clang-format` and `clang-tidy`. When set, only this directory is searched. |

Without the override, the LLVM tools are looked up on `PATH`, then in `C:\Program Files\LLVM\bin` on Windows and `/opt/homebrew/opt/llvm/bin` on macOS. Major version 23 is required. If it is missing the step fails with an install hint: `winget install LLVM.LLVM --version 23.1.7` on Windows, `brew install llvm` on macOS.

clang-tidy never skips silently. With C++ files and no `compile_commands.json` in the compile database directory, the step fails and says how to produce the file (CMake `-DCMAKE_EXPORT_COMPILE_COMMANDS=ON`).

## JS rules and their C++ counterparts

The full mapping, and the list of JS rules with no C++ equivalent, is in the [anti-slop-cpp README](anti-slop-cpp/README.md#js-rule-to-c-mapping).
