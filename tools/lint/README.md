# Linting

`bun run lint` runs every linter for JS, TS and C++ and exits 1 if any step fails. Every step runs even after an earlier one fails, and a PASS or FAIL summary is printed at the end.

| Command | What it runs |
| --- | --- |
| `bun run lint` | Oxlint, anti-slop-cpp, clang-format `--dry-run --Werror`, clang-tidy |
| `bun run lint:js` | Oxlint only |
| `bun run lint:cpp` | anti-slop-cpp, clang-format, clang-tidy, clang-tidy (wasm) |
| `bun run lint:wasm` | clang-tidy on the WebAssembly sources only (see [WebAssembly sources](#webassembly-sources)) |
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

## WebAssembly sources

`engine/wasm/src` and `engine/wasm/include`, the `_wasm` files and `platform-wasm/` are built only by Emscripten (D-52). They have no native compile command, so the native clang-tidy step skips them and prints them. The `clang-tidy (wasm)` step checks them against the WebAssembly build's compile database, `build/wasm-release/compile_commands.json`, with the same `.clang-tidy` config. It runs in `bun run lint` and `bun run lint:wasm`, and in the wasm CI job.

If that database is missing, the step prints `skipped:` and says to run `bun run configure wasm-release`. The summary shows the same text. If `SCX_WASM_COMPILE_DB_DIR` is set and its database is missing, the step fails instead. CI sets it, so a CI run never skips.

Failure modes, and what the step does about each:

1. **Emscripten's headers are not found.** The compile command names only `em++`. emcc adds the sysroot's libc++ and C headers itself, so clang-tidy fails with `'array' file not found`. The step passes `--extra-arg=--sysroot=` with the sysroot under `build/emsdk`, and the sysroot's `include/compat` directory for `xlocale.h` (the one emcc adds with `-iwithsysroot`).
2. **The database has a flag clang does not know.** emcc takes `--use-port=` (the emdawnwebgpu port), and clang reports `unknown argument`. The step writes a filtered copy of the database to `build/wasm-tidy/` without that flag. The build's own database is not changed.
3. **The target triple is the host's.** The compile command has no `--target`, because emcc adds `wasm32-unknown-emscripten` itself. Without it, clang-tidy parses for x86_64, so `__EMSCRIPTEN__` code and type sizes differ. The step passes `--extra-arg=--target=wasm32-unknown-emscripten`.
4. **Emscripten's clang is not LLVM 23.** Emscripten 7.0.5 uses clang 24 (`clang version 24.0.0git`), and clang-tidy is LLVM 23.1.7 (D-25). The sysroot headers are parsed by clang-tidy 23. A header that needs a newer clang shows as a `clang-diagnostic-error` in the sysroot. The step does not hide it. Fix it by moving the pin, not by filtering the output.
5. **A file is tidied twice.** The WebAssembly-only sources are skipped by the native step and checked only by the wasm step, so each `.cc` and `.h` there is checked once. A shared header (for example `engine/gpu/include`) is checked by both steps when a wasm source and a native source include it. Both reports are real, and one fix clears both.
6. **The step passes without checking.** It never passes quietly. If the database is missing and not requested, the step prints `skipped` (above). A WebAssembly source with no entry in the database is a failure that names the file, because clang-tidy would otherwise pick a command from a different file.
7. **The sysroot is missing.** If `build/emsdk` is not installed, the step fails and names `bun run configure wasm-release`. The sysroot is created by the first emcc run, so a configure alone is not enough. Run `bun run build wasm-release` first.
8. **The LLVM tool is the wrong version or missing.** The step uses `requireLlvmTool`, which fails for any major version other than 23 and prints the install hint (`SCX_LLVM_BIN` applies here too).
## Environment variables

| Variable | Meaning |
| --- | --- |
| `SCX_COMPILE_DB_DIR` | Directory holding `compile_commands.json` for clang-tidy. Default `build`. |
| `SCX_WASM_COMPILE_DB_DIR` | Directory holding the WebAssembly build's `compile_commands.json`. Default `build/wasm-release`. The step is skipped when that is absent and this is unset. |
| `SCX_LLVM_BIN` | Directory holding `clang-format` and `clang-tidy`. When set, only this directory is searched. |

Without the override, the LLVM tools are looked up on `PATH`, then in `C:\Program Files\LLVM\bin` on Windows and `/opt/homebrew/opt/llvm/bin` on macOS. Major version 23 is required. If it is missing the step fails with an install hint: `winget install LLVM.LLVM --version 23.1.7` on Windows, `brew install llvm` on macOS.

clang-tidy never skips silently. With C++ files and no `compile_commands.json` in the compile database directory, the step fails and says how to produce the file (CMake `-DCMAKE_EXPORT_COMPILE_COMMANDS=ON`).

## JS rules and their C++ counterparts

The full mapping, and the list of JS rules with no C++ equivalent, is in the [anti-slop-cpp README](anti-slop-cpp/README.md#js-rule-to-c-mapping).
