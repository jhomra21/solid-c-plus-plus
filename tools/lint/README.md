# Linting

`bun run lint` runs every linter for JS, TS and C++ and exits 1 if any step fails. Every step runs even after an earlier one fails, and a PASS or FAIL summary is printed at the end.

| Command | What it runs |
| --- | --- |
| `bun run lint` | Oxlint, anti-slop-cpp, clang-format `--dry-run --Werror`, build-flags, clang-tidy |
| `bun run lint:changed` | the same steps, clang-tidy on what changed only (see [Linting what changed](#linting-what-changed-d-70)). Required before a commit |
| `bun run lint:js` | Oxlint only |
| `bun run lint:cpp` | anti-slop-cpp, clang-format, build-flags, clang-tidy, clang-tidy (wasm) |
| `bun run lint:wasm` | clang-tidy on the WebAssembly sources only (see [WebAssembly sources](#webassembly-sources)) |
| `bun run lint:fix` | `oxlint --fix`, `anti-slop-cpp --fix`, `clang-format -i` |
| `bun run typecheck` | `tsc` over `tools/lint/**/*.ts` |
| `bun run test:lint-rules` | The fixture tests of anti-slop-cpp, and the tests of the build-flags step |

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

## Linting what changed (D-70)

`bun run lint:changed` is the lint before a commit. Before a merge to master, the full `bun run lint` must have passed in CI on exactly that commit.

"Changed" is every file that differs from the merge base of `HEAD` and `origin/master`, plus staged, unstaged and untracked files. clang-tidy (and clang-tidy (wasm)) checks the changed C++ files and every C++ file that includes a changed file, directly or through others. Oxlint, anti-slop-cpp, clang-format and build-flags take seconds and check everything. clang-tidy checks everything when something changed that can alter the result for any file.

The includes are read from the `#include` lines of the repository's own files, not from ninja's recorded dependencies: ninja knows only what the last build compiled, so it has nothing for a new file or another platform's file, and goes stale.

Ways this can fail, listed before it was written (D-18). `tools/lint/changed.test.ts` has a case for each name in brackets.

1. **A file that includes a changed header is not checked.** Every `#include` line counts, whatever `#if` is around it. [includer]
2. **A header two levels down** changes and the file at the top is not checked, or two headers that include each other loop for ever. [levels]
3. **An include could mean more than one file**, or is written with `..`, or in other letter case than the file (Windows and macOS accept that). Every file whose path ends the way the include says counts. [candidates]
4. **An include through a macro** names no file. A file that has one is checked when any header changes. [macro]
5. **An included file is not a header** by its name (`.inc`). It is followed like any other. [other-extension]
6. **A header is deleted**, so no file on disk matches its includers' lines. The old path still counts. [deleted]
7. **A header is renamed**, and the files that include the old name are not checked. A rename is a deletion and a new file. [renamed]
8. **A new file is not in git yet.** Untracked files count. [untracked]
9. **A change is only staged**, or staged and then undone in the working tree. Both count. [staged]
10. **A generated header changes.** The headers generated from `schema/` are checked in, so they count like any header, and a change to the schema or its generator checks everything. [generated]
11. **There is no merge base** (no `origin/master`, or a shallow clone), and nothing is checked. The command fails. [no-base]
12. **The configuration changes** and old findings stay hidden: a `.clang-tidy`, `.clang-format`, `tools/lint/`, `tools/build/`, a `CMakeLists.txt` or `*.cmake`, `cmake/`, `CMakePresets.json`, `deps.lock.json`, `third_party/`, `schema/` or `tools/schema/` checks everything and says which file caused it. Markdown does not. [config]
13. **No C++ file is affected**, and the step fails for lack of a compile database, or says nothing. It says so and passes. [nothing]

## Performance rules (D-58)

D-58 accepted nine performance rules. A, F and I are about how a number is measured and are checked in review or by the stress-daw E2E. B, C, D, E, G and H are enforced here. Rules B, D, E, G and H are anti-slop-cpp rules (their details are in the [anti-slop-cpp README](anti-slop-cpp/README.md#the-d-58-performance-rules)); C is its own step. All of them run in `bun run lint` and `bun run lint:cpp`, and fail it.

| D-58 rule | Enforced by | What fails |
| --- | --- | --- |
| B. No inline assembly; intrinsics only in `engine/simd/` | `no-inline-assembly` | `asm`, `__asm`, `__asm__` anywhere (also in `engine/simd/`), or an intrinsic header (`immintrin.h`, `xmmintrin.h`, `arm_neon.h`, `wasm_simd128.h`, ...) outside `engine/simd/`. A symbol-renaming asm label is not inline assembly. |
| C. No fast-math | `build-flags` step (`tools/lint/build-flags.ts`) | `-ffast-math`, `-Ofast`, `/fp:fast`, `-ffp-contract=fast`, `-funsafe-math-optimizations`, and also `-ffp-model=fast`, `-ffinite-math-only`, `-fassociative-math`, `-freciprocal-math`, in any `CMakeLists.txt`, `*.cmake`, `cmake/` file or preset file. A CMake `#` comment is not read, so a comment can explain the ban. `-ffp-contract=off` and `/fp:precise` pass. |
| D. Size static asserts on GPU-facing structs | `require-size-static-assert` | A struct in `engine/gpu/include/` with no `static_assert(sizeof(X) == N)` in the same file, unless a field's size depends on the target (see the anti-slop-cpp README). |
| E. Hot-path containers need a reason | `require-perf-comment-for-hot-path-types` | `std::list`, `map`, `set`, `function`, `shared_ptr` in a hot-path file without a `// PERF: reason` on the same line or just above. |
| G. Branch hints need a profile | `require-perf-comment-for-branch-hint` | `[[likely]]`, `[[unlikely]]`, `__builtin_expect` without a `// PERF:` comment that says "profile" or names a path under `artifacts/`. |
| H. Concurrency needs a decision | `restrict-concurrency-primitives` | `std::thread`, `atomic`, `mutex`, `condition_variable` and relatives in a file that is not in `CONCURRENCY_ALLOW_LIST`. |

How they are tested: `bun run test:lint-rules` runs the anti-slop-cpp CLI on fixture trees (one per rule, with the exact expected output, false positives included) and `build-flags.test.ts` for rule C (every banned flag, the safe neighbours, comments, JSON presets, the CLI exit code, and this repository's own files).

### Maintaining the lists

- **Hot-path files (E):** `HOT_PATH_FILES` in `tools/lint/anti-slop-cpp/rules/require-perf-comment-for-hot-path-types.ts`. Add a file when it holds per-frame, per-op or per-glyph code.
- **Concurrency allow-list (H):** `CONCURRENCY_ALLOW_LIST` in `tools/lint/anti-slop-cpp/rules/restrict-concurrency-primitives.ts`, one entry per file with the decision that allowed it:

| File | Decision |
| --- | --- |
| `engine/gpu/src/renderer.cc` | D-42, D-23: the GPU startup worker thread |
| `engine/gpu/src/device.h`, `device_common.cc` | D-42: error and device-lost state written by Dawn's callbacks |
| `engine/gpu/src/shader_cache.h`, `shader_cache.cc` | D-42: the shader cache |
| `engine/gpu/src/frame_slots.h` | D-54: the slot flags a map callback sets |
| `engine/core/src/startup_trace.cc` | D-42: startup marks written from the GPU worker |
| `engine/platform/include/scx/platform/window.h` | D-40: `invalidate()` for the draw-on-demand loop |
| `engine/tree/include/scx/tree/live_slots.h` | D-23: live slots for the planned render thread |
| `engine/js-v8/src/platform.cc`, `v8_runtime.cc` | D-43: the process-wide V8 platform, runtime ids |
| `engine/js-v8/src/watchdog.h`, `.cc` | D-61 Q2: the dev watchdog thread |
| `engine/js-jsc/src/jsc_runtime_mac.cc` | D-44: JavaScriptCore host registry and counters |
| `engine/js-jsc/src/memory_watchdog_mac.h`, `.cc` | D-44: the memory watchdog thread |
| `engine/services/src/worker_host.h`, `worker_host_win.cc`, `worker_host_mac.mm` | D-74: starts the one service thread of an app and waits for its end |
| `engine/services/include/scx/services/outbox.h`, `src/outbox.cc` | D-74: the mutex of the answers |

| `engine/services/src/call_queue.h`, `call_queue.cc` | D-74: the mutex of the calls, and the wait for a cancel |
| `engine/services/lab/test_services.cc` | D-74: lets a test put the steps of two threads in order (debug and sanitizer builds only) |
| `engine/services/model/baton.h`, `baton.cc` | D-74: lets one thread of the service model move at a time, so a run can be replayed |
| `engine/services/race-lab/main.cc` | D-74: a race on purpose, to see that the thread sanitizer reports one |

Files with `.mm` suffix (`tools/bench/darwin/bare_metal_mac.mm` has a `std::atomic`) are not parsed by anti-slop-cpp, so none of these rules sees them.

### Rule F (allocations per frame)

Not a lint: `perf.json` of `scx-stress-daw` reports `allocsPerFrame`, and `tools/e2e/stress-daw.test.ts` checks it does not grow. See [examples/stress-daw/README.md](../../examples/stress-daw/README.md#allocations-per-frame-d-58-f).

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

## clang-tidy in parallel

clang-tidy reads its files one after the other on one core and has no jobs flag, so both clang-tidy steps run a pool of processes, one file each (D-68). The step ends with `checked N of M files, J at a time` and fails unless N is M.

`J` is the job limit that the builds and the E2E tests also use ([tools/build/README.md](../build/README.md#how-much-of-the-machine-the-tools-take-d-69)): on a developer machine at most 8 processes and at most half of the logical cores, below normal priority; with `CI=true` every core; and never more than one for each GiB of memory. The largest files (the ones that include V8 or Dawn) peaked at 680 MB in one clang-tidy, and the median file at 330 MB (Windows, LLVM 23.1.7, 2026-12-28). `SCX_JOBS` overrides it. anti-slop-cpp and clang-format take seconds and run as before.

Ways the pool can fail, listed before it was written (D-18):

1. **Too many processes use up the memory**, and the machine pages or a process dies. The number of processes is limited by memory as well as by cores.
2. **Two files' output mixes**, so a finding reads as belonging to another file. Each process's output is collected and printed whole.
3. **A pipe fills up and the process hangs**, because nothing reads it while the step waits for the exit. Both streams are read while the process runs.
4. **A failure is lost:** a later file that passes overwrites an earlier failure. Any failed file fails the step.
5. **A crash reads as success**, for example a process ended by a signal with no exit code. Only exit code 0 passes.
6. **clang-tidy cannot start**, and the step passes, or the error ends the run with other processes still going. It is a failure of that file; the other files are still checked.
7. **A file is left out or checked twice.** The step prints how many files it checked, and fails if that is not the number it was given.
8. **A bad `SCX_JOBS` is ignored** and the default runs, or `0` runs nothing and passes. Anything but a whole number above 0 is an error. Empty means unset, as with the other variables here.
9. **The findings change, or bury each other.** A header has no compile command, and clang-tidy picks one for each file by itself, so batching does not change it. But a process for each file reports a header's finding once for every file that includes the header (147 times for one in `geometry.h`), so a finding that was already printed, the same text with its notes, is not printed again. Every file that reports it still fails, and a file that fails for any other reason than printed findings says so by name. Output is in the order of the file list, so two runs print the same text.
10. **A terminal loses color**, because the output is a pipe now.
11. **The pool takes the whole machine**, which other work also runs on (D-69). On a developer machine it starts at most 8 processes and no more than half of the logical cores. CI uses every core.
12. **The pool makes a developer machine sluggish** while it is used for something else. There its processes run below normal priority, so other programs go first; CI keeps normal priority. A process that has already exited when its priority is set must not fail the step.

## Environment variables

| Variable | Meaning |
| --- | --- |
| `SCX_COMPILE_DB_DIR` | Directory holding `compile_commands.json` for clang-tidy. Default `build`. |
| `SCX_WASM_COMPILE_DB_DIR` | Directory holding the WebAssembly build's `compile_commands.json`. Default `build/wasm-release`. The step is skipped when that is absent and this is unset. |
| `SCX_LLVM_BIN` | Directory holding `clang-format` and `clang-tidy`. When set, only this directory is searched. |
| `SCX_JOBS` | How many clang-tidy processes run at once, a whole number above 0. It also limits builds and the parallel E2E group. Default in [clang-tidy in parallel](#clang-tidy-in-parallel). |

Without the override, the LLVM tools are looked up on `PATH`, then in `C:\Program Files\LLVM\bin` on Windows and `/opt/homebrew/opt/llvm/bin` on macOS. Major version 23 is required. If it is missing the step fails with an install hint: `winget install LLVM.LLVM --version 23.1.7` on Windows, `brew install llvm` on macOS.

clang-tidy never skips silently. With C++ files and no `compile_commands.json` in the compile database directory, the step fails and says how to produce the file (CMake `-DCMAKE_EXPORT_COMPILE_COMMANDS=ON`).

## JS rules and their C++ counterparts

The full mapping, and the list of JS rules with no C++ equivalent, is in the [anti-slop-cpp README](anti-slop-cpp/README.md#js-rule-to-c-mapping).
