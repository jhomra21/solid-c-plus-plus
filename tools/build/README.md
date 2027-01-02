# Build tooling

| Command | What it does |
| --- | --- |
| `bun run configure [preset]` | `cmake --preset`, then copies `compile_commands.json` to `build/` for clang-tidy |
| `bun run build [preset]` | `cmake --build build/<preset>` |
| `bun run scx -- bundle <entry> [-o out]`, `bun run scx -- dev <entry> [--web]` | the `scx` CLI (`packages/cli/README.md`): bundle a Solid app, or run it in the native host (or the browser) and reload on every save |
| `bun run smoke [preset]` | runs `build/<preset>/bin/scx-smoke` |
| `bun run schema` | regenerates `engine/tree/include/scx/tree/schema.h` and `schema/generated/schema.ts` from `schema/*.json` (needs clang-format: `PATH` or `SCX_LLVM_BIN`) |
| `bun run schema:check` | exits 1 when a generated schema file is stale; CI runs it before the build |
| `bun run test:e2e` | every `tools/e2e/*.test.ts`: `stress-daw` (the 32k-node scene in both variants: counts, bench fields, zero idle JS calls, stall, determinism, `artifacts/e2e/stress-daw/`), `hello` (Phase 1 M1, `examples/hello` on `scx::run`: Rune's captures, ten byte-identical snapshots per adapter, the tree dump against `schema/generated/tree-dump.schema.json`, `--list-scenes`, every failure in `engine/scx/README.md`, the startup marks; `artifacts/e2e/hello/`), `hello-script` and `reconcile` (Phase 1 M4: `hello --script` taps and the failure list of the script runner; the reconciler, event buffer and virtual clock on `examples/reconcile-lab`; `artifacts/e2e/hello-script/`, `.../reconcile/`), `pointer-window` (Windows only: a posted press and release in `scx-hello`'s window; `artifacts/e2e/pointer-window/`), `hello-window` (window screenshot and pixel probes, `artifacts/e2e/hello-window/`), `hello-tree` (tree dump, offscreen PNGs at 1x and 2x on hardware and WARP, `artifacts/e2e/hello-tree/`), `ops-replay` (every bad op buffer is refused and leaves the tree unchanged, `artifacts/e2e/ops-replay/`) and `schema` (the stale check), plus `js-bridge`, `solid-writer`, `cards-solid` and `hello-solid` (M3a: every failure of the JS bridge and of `@scx/solid`'s writer, and the two Solid examples against their C++ twins; `artifacts/e2e/js-bridge/`, `.../solid-writer/`, `.../cards-solid/`, `.../hello-solid/`). Needs a window and a GPU session; on macOS it runs on Metal and skips the WARP cases |
| `bun run test:e2e` (its `hello-solid`, `cards-solid`, `primitives`, `tokens` and `shorthands` files are the Phase 2 M4 ones) also runs `startup` (the shader cache cold, warm, corrupt and unwritable; the GPU worker thread; the D3D11 default and WARP on both backends; `artifacts/e2e/startup/`). `bun run bench:startup -- --exe <path> [--cold-cache]` prints the median of every startup mark over 20 launches (D-41). `bun run test:build` | end-to-end tests of `cmake/Deps.cmake` (wrong hash, missing entry, malformed JSON, download failure, a dependency with a patch, ...) |

The default preset is `win-debug` on Windows and `mac-debug` on macOS. Presets: `mac-debug`, `mac-release`, `mac-asan`, `mac-tsan`, `win-debug`, `win-release`, `win-asan`, and the JavaScriptCore ones `mac-debug-jsc`, `mac-release-jsc` and `spike-jsc` (the release one, named in the plan). `wasm-release` (M4c) builds the engine for the browser with Emscripten: the first `configure wasm-release` installs the pinned emsdk (`deps.lock.json` entry `emsdk`, SHA-256 checked) into the ignored `build/emsdk`, runs `emsdk construct_env` for the environment, and CMake downloads the emdawnwebgpu port (entry `emdawnwebgpu`, the same Dawn release as the native pin). It writes `build/wasm-release/bin/scx.js` and `scx.wasm`, does not touch `build/compile_commands.json`, and has no `smoke`. See `engine/wasm/README.md`. Presets set `SCX_JS_BACKEND` (`v8` by default; `jsc` is macOS only and does not download V8). Every executable is built by either backend's preset into its own `build/<preset>/bin/`; the E2E tests run each JS case on every backend whose folder they find (`SCX_PRESET` and `SCX_JSC_PRESET` name them, `SCX_BACKENDS=v8` or `jsc` limits a run). `bun run configure <preset>` overwrites `build/compile_commands.json`: configure the default preset last, before `bun run lint`. M2 added no `headless` preset: `scx-hello --snap` and `scx-ops-replay` are built by every preset and need no window.

**Sanitizers (D-57 Q6).** `bun run test:asan` builds `win-asan` (MSVC AddressSanitizer, no leak check; the MSVC container annotations are off because the prebuilt Dawn library does not carry them) or `mac-asan` (ASan, UBSan and a leak check, with `leaks --atExit` when LeakSanitizer is unavailable) and runs the C++-only E2E executables under it. JS executables are excluded. CI runs it in the `asan` job on both OSes.

`bun run test:tsan` (macOS only, MSVC has no thread sanitizer) builds `mac-tsan` and runs the tests of the code that crosses threads; `tools/e2e/race.test.ts` first shows that it reports a race that is there on purpose. CI runs it in the `asan` job of the macOS workflow.

### Targets added in M2

`scx-yoga` (third party, built from the pinned source like FreeType), `scx-tree`, `scx-headless` and the executables `scx-hello-tree` and `scx-ops-replay`.

### Targets added in Phase 1 M1

`scx-frame` (`scx::frame`, the frame pipeline that was `scx-headless`; the WASM build links it too), `scx-runner` (`scx::runner`, `scx::run` and the flags; native only) and the executable `scx-hello`, which replaces `scx-rune-hello`. `scx-ops-replay` stays in `engine/headless`. See `engine/scx/README.md`.

On Windows the wrapper finds Visual Studio with `vswhere`, runs `vcvars64.bat` once and gives that environment to CMake, Ninja and clang-tidy (`msvc.ts`). It needs CMake 4.4 or newer: it tries `SCX_CMAKE`, then `PATH`, then `C:\Program Files\CMake\bin\cmake.exe`, and takes the first that is new enough. Visual Studio's bundled CMake is older and is skipped.

## How much of the machine the tools take (D-69)

Ways the job limit can fail, listed before it was written (D-18):

1. **A command takes the whole machine**, which other work also runs on. Every command that starts many processes takes the same limit: `bun run build` for every preset, the build of `test:asan`, both clang-tidy steps and the parallel E2E group. On a developer machine it is at most 8 and at most half of the logical cores.
2. **One job starts threads of its own**, so 8 jobs use far more than 8 cores. `emcc` and `wasm-opt` get the same limit.
3. **The processes use up the memory.** There is at most one for each GiB.
4. **CI gets the developer limit** and takes longer. With `CI=true` it uses every core.
5. **A bad `SCX_JOBS` is ignored**, or `0` runs nothing and passes. Anything but a whole number above 0 is an error. Empty means unset.
6. **Low priority breaks a command or a measurement.** A process that has already exited when its priority is set is not an error, and the E2E files that measure time keep normal priority.

The number is `jobLimit()` in `jobs.ts`. On a developer machine it is at most 8 and at most half of the logical cores; with `CI=true` it is every core; in both it is at most one for each GiB of memory. `SCX_JOBS=<n>` overrides it for all of the commands above, for example `SCX_JOBS=6` while the machine is in use. Their processes run below normal priority on a developer machine. The limit is for one command: run one heavy command (build, lint, tests) at a time. `bun run build` passes `--parallel` to `cmake`, so `CMAKE_BUILD_PARALLEL_LEVEL` has no effect on it.

## Benchmarks

`bun run bench` and `bun run bench:compare` measure an executable against Rune (D-38): see [tools/bench/README.md](../bench/README.md).

## Dependencies

`deps.lock.json` pins each dependency by version, URL and SHA-256. `scx_dependency(<name>)` in `cmake/Deps.cmake` downloads it, checks the hash and fails with a message on a mismatch. A new entry needs the hash of the file as published: download it once, run `sha256sum`, and review it before you commit.

#### Mirrors and download failures

An entry may list `"mirrors"`: more URLs for the same file, checked against the same `sha256`. `scx_dependency` tries `url`, then each mirror in the order listed, and keeps the first download that succeeds. Add a mirror only after you have downloaded it yourself and checked its SHA-256 against the pin. Today only `freetype` has one (SourceForge). On 2026-12-12 Savannah returned HTTP 504, and the SourceForge file had the pinned hash. For `harfbuzz` the freedesktop.org path I tried returned 404, so it stays on GitHub. I did not check mirrors for stb, Yoga, emsdk, Dawn or V8, so those stay on their single URL.

Failure modes, and what each one does:

1. **A mirror serves a different file.** The SHA-256 check runs on every download. A mismatch fails configure at once, names the URL and the expected and actual hashes, and deletes the file. No other URL is tried, so a bad mirror never passes a file on silently. Fix the lock file only after you have verified the new file.
2. **A URL cannot be downloaded** (no connection, DNS failure, HTTP error, missing file). The attempt is logged as `scx_dependency: '<name>' download failed from <url>: <reason>`, and the next URL is tried. Only this case moves on to the next URL.
3. **A server accepts the connection and then stalls.** `file(DOWNLOAD)` gives up after 60 seconds without data (`INACTIVITY_TIMEOUT`). That counts as a failed download, so case 2 applies.
4. **Every URL fails.** Configure fails with `download of '<name>' failed from every URL in the lock file:`, followed by one line per URL with its reason, in the order tried.
5. **A partial download.** Each attempt writes to `<archive>.part`. The file is renamed to the archive name only after its hash matches, so an archive in the cache is always complete and verified. A failed attempt deletes its `.part`. If configure is killed mid-download, a `.part` can remain; the next attempt overwrites it, and the cache never reads it as an archive.
6. **Order of attempts.** A verified archive already in `scx-downloads/` is hash-checked and used with no network access. Otherwise the order is `url`, then each mirror in the order listed, and every attempt uses the same `sha256`.
7. **A malformed `mirrors` value** (not an array, or an item that is not a URL) fails configure before any download, and the message names the entry.

When a download succeeds, the configure log says which URL the file came from: `scx_dependency: 'freetype' 2.15.0 downloaded from <url>`.

### Carrying a patch (D-67)

An entry of `deps.lock.json` may name one patch: `"patch": "third_party/patches/<name>.patch"`, a path from the folder of the lock file. `scx_dependency` unpacks the verified archive into `build/<preset>/_deps/scx_<name>-patched-<archive hash>-<patch hash>/`, applies the patch there with `git apply`, and gives that folder to the build. Every preset does this, because all of them read the same entry. A patched dependency needs git at configure time; the others do not.

Carried today: `yoga`, with `yoga-exact-cache.patch` (D-67), so that a tree laid out after an edit equals the same tree laid out fresh. The layout cache compares sizes exactly. A node with children is answered from an earlier layout only while it is asked the same things in the same order as then: it keeps the visits of its last layout (at most 256), and at the first other visit it is calculated again from nothing. A text is answered from an earlier layout only for the same question, unless it is marked with `YGNodeSetHasFixedMeasure`: `engine/tree` marks text with `text_wrap: none`, which has one size. **Text that wraps must not be marked** (planted bug `fixed-measure-on-wrap`).

Also carried: `sheenbidi`, with `sheenbidi-l1-reset.patch`, a fix that upstream has made since 3.1.0 and not released. Without it `[bidi-conformance]` in `tools/e2e/text-conformance.test.ts` fails in 734 cases. Drop it with the first release that has commit `180f3b8`.

- **Add a patch.** Unpack the archive, run `git init` and commit everything in the unpacked folder, make the change, and write `git diff > <name>.patch`. In PowerShell 7 or `cmd` check that the file has LF line endings. Above the first `diff --git` line, say which version it is for, what it changes and why, and that the source is a modified copy under its own license: the patch file is where this repository says so. Put it in `third_party/patches/`, name it in the entry, and record the decision in `docs/decisions.md`. A test has to show what goes wrong without it.
- **Change a patch.** Edit the file. The next `bun run build` configures again and builds from a new folder. Old patched folders stay in `_deps` until you delete the build folder; nothing reads them.
- **Drop a patch.** Remove the `"patch"` line and the file. The build goes back to the archive's own source.
- **Not supported:** more than one patch for a dependency, and a patch for a source file with CRLF line endings.

**When you upgrade Yoga:**

1. Change `version`, `url` and `sha256`, and run `bun run configure`. It fails when the patch does not apply.
2. Search the new source for `inexactEquals`. `yoga/algorithm/Cache.cpp` and `calculateLayoutInternal` in `yoga/algorithm/CalculateLayout.cpp` must have none left. Yoga's main branch (d2023f7) also has one pair in `isCachedForOwnerSize`, which belongs to the cache and needs the same change. In 3.2.1 the other uses that run read only the current style, so they give an edited tree and a fresh one the same answer; check that again for a new version.
3. Make the patch again for the new version, also when it still applies.
4. Run `bun test tools/e2e/layout-exact.test.ts tools/e2e/layout-fuzz.test.ts`, `bun run test:props`, and `edits-equal-fresh` with the nightly profile. Then run `scx-layout-fuzz` of the release build with a million cases for each `--text` and `--relink`. They fail when the cache takes a small change as none, or answers from an earlier layout what it should not.
5. If Yoga compares exactly by itself, drop the patch and keep the tests.
6. Read `calculateLayoutInternal` and `calculateBaseline` in the patch against the new source. What a parent reads from a child after a visit must be part of the `Visit` that is kept: in 3.2.1 that is the measured size and the baseline. For a text, `reuseEarlierResult` has to leave the cached measurements in the order a fresh tree would have them. A node with `position: static` or `display: contents` would let a node read more than its own children; `engine/tree` sets neither. Yoga's main branch has fixes near this (abc8ae8a for a flex basis, 6fff7953 for baselines). Both change the layout of new trees, and with them on 3.2.1 12 and 121 of a million random cases still differed.

How carrying a patch can go wrong, and the check for each. Written before the code (D-18). The name in brackets is the title of the case that proves the row, in `deps-patch.test.ts` unless the row says otherwise.

| # | How it can go wrong | Check |
| --- | --- | --- |
| P1 | The patch no longer applies, for example after an upgrade. [patch-rejected] | Configure fails, names the dependency, its version, the patch file and what to do, and leaves no source folder a later configure would accept. |
| P2 | The patch is applied twice. [patch-once] | Configuring again leaves the source as it was. |
| P3 | Configure stops halfway, so the source is unpacked and not patched, or partly patched. [patch-interrupted] | The folder counts only once a marker is written, after the patch. Without the marker it is deleted and made again from the archive. |
| P4 | A build folder configured before the patch existed keeps the unpatched source. [patch-added-later] | A patched source has a folder of its own. `cmake --build` alone configures again, because the lock file is a configure input. |
| P5 | The patch file changes and the old source stays in use. [patch-edited] | The folder's name holds the hash of the patch, and the patch is a configure input, so `cmake --build` alone picks up the change. |
| P6 | The dependency's archive changes and the source patched from the old one stays in use. [patch-new-archive] | The folder's name also holds the hash of the archive. |
| P7 | The patch is dropped from the lock file and the patched source stays in use. [patch-dropped] | The entry without a patch uses the unpatched folder again. |
| P8 | The patch file has CRLF line endings, so it applies on no machine or only on some. [patch-crlf] | `.gitattributes` checks it out with LF. Configure refuses a CRLF patch and says so. |
| P9 | Git's own settings change what is written: Git for Windows sets `core.autocrlf=true`, which turned the patched files to CRLF in the prototype. [patch-git-settings] | Git runs without the system and user configuration. The patched file is byte for byte the expected one. |
| P10 | `git apply` inside another repository skips files of an ignored folder and reports success. [patch-inside-repository] | Git may not look for a repository above the source, and a `GIT_DIR` of the caller is not passed on. |
| P11 | `git apply` reports success and changed nothing, for any other reason. [patch-changed-nothing] | Every file the patch names must differ from the archive's afterwards, or configure fails. |
| P12 | There is no git. [patch-no-git] | Configure fails and says which dependency needs it. A dependency with no patch does not need git. |
| P13 | The patch path is missing, a folder, absolute, not a string, or leaves the repository. [patch-path] | Configure fails before any download and names the entry and the path. |
| P14 | The archive's SHA-256 is no longer checked once a patch is involved. [patch-hash-checked] | A wrong hash fails as before, also when a patched source already exists. |
| P15 | A CI cache brings back an old source. [patch-old-cache] [cache-holds-no-source] | The workflows cache only downloaded archives and emsdk, never `_deps`. A restored archive is hashed and patched with the patch of the commit. |
| P16 | One preset gets the patch and another does not. [layout-is-exact] in `tools/e2e/layout-exact.test.ts` | Every preset reads the same lock entry. The behaviour the patch gives is tested on the native build and on the WebAssembly module, and on macOS by its scheduled run. |
| P17 | The patch applies after an upgrade but no longer does its job, because the new version compares in a new place. [layout-is-exact] | The same test checks what the patch is for, not its text. |

#### An edited tree against a fresh one, the cases left after D-67

The rule: after any edits the layout is bit for bit that of a fresh tree with the same styles. Yoga visits a node several times in one layout (measured, then laid out), and a later visit can read what an earlier one left on the node or below it. In a fresh tree that is what this layout left. In an edited tree it can be what an earlier layout left. Written before the code (D-18). Counts are cases that differ in one million random ones, before the fix, where each edited node links its children again, as `engine/tree` does.

| # | How it can go wrong | Check |
| --- | --- | --- |
| E1 | A flex basis worked out in an earlier layout is kept, for example the 0 that a parent of definite height gives its only flexible child. 581 cases. [basis-of-earlier-layout] | Pin `stale-flex-basis.ts` of `edits-equal-fresh`. |
| E2 | A flex basis is worked out in this layout, but the container's measurement comes from the cache, so the basis that measurement gives the child in a fresh tree is missing when the container is laid out. The unchanged code hides this behind E1: it is what is left, 41 cases, once Yoga stops keeping old bases (`WebFlexBasis`). [basis-of-skipped-measure] | Pin `flex-basis-after-cached-measure.ts`. |
| E3 | A row measured before it is laid out reads baselines from positions and sizes below its items, which are those of an earlier layout. 295 cases. [baseline-of-earlier-layout] | Pin `baseline-of-earlier-layout.ts`. |
| E4 | A text whose maximum is below its minimum has no single size: Yoga gives the maximum or the minimum, depending on which measurement the cache holds. 3 cases. [text-max-below-min] | Pin `text-max-below-min.ts`. |
| E5 | A node is visited again and its parents are not, so the parent answers from a cache that was right for another order of visits. [resize-and-relink] | The random edits also run with resizes, and with and without linking children again. |
| E6 | The fix changes a fresh layout. [fresh-unchanged] | Goldens, tree dumps and fuzz hashes stay as they are, and the fresh layouts of a million random trees are bit-identical before and after. |
| E7 | The fix lays out more than it has to, or keeps too much, so trees get slower. [layout-cost] | Release builds before and after: edits on about 6,500 nodes with and without flex bases and baseline rows, 3,000 siblings, ten levels of nesting, a first layout, and the stress scene. |
| E8 | A pin passes without its fix, so it proves nothing. [pin-can-fail] | Each pin is run with its fix taken out, and fails: E1 without `WebFlexBasis` (`engine/tree/src/layout.cc`), E2 to E4 with `WebFlexBasis` and a patch that only compares exactly. |
| E9 | The visits a node keeps grow without a limit, because in deep nesting Yoga visits a node exponentially often. (A node past the limit cannot answer wrongly: a list that does not fit the visits stops matching, and the node is calculated again.) [visit-limit] | `LayoutResults::MaxVisits`: a node with that many is calculated in each layout. `scx-layout-fuzz --deep 1` nests trees so deep that nodes pass the limit, and reports the most visits a node kept. |
| E10 | A text that wraps: its height depends on the width it is offered. Yoga's cache answers a measured leaf from the result of another question when that seems to fit, so which answer it gives depends on the questions before, also those of an earlier layout. scx text does not wrap yet, so no app reaches this. 301 cases. [equal] [known-cases] | `scx-layout-fuzz --text wrap` in `tools/e2e/layout-fuzz.test.ts`. |
| E11 | The random edits stop finding anything, because the generator changed or a fixed seed no longer reaches a hard case, and everything looks fine. [known-cases] | The cases that failed before each fix are run by number next to the random ones. `layout-fuzz.test.ts` was run against the patches of f8cff21 and 2c16321, and fails with each. |
| E12 | A text is marked as having one size whatever it is asked, and it can wrap: it gets the stale sizes of E10. [equal] | A measured node is taken to wrap until `YGNodeSetHasFixedMeasure` says otherwise, so forgetting the mark costs time and not correctness. `scx-layout-fuzz --text wrap` never sets it. |
| E13 | A node changes from one kind to the other and answers with results of the kind it was. [equal] | Setting the mark to another value marks the node dirty, which drops its results. `scx-layout-fuzz --text mixed` has both kinds in one tree and changes nodes from one to the other between edits. |

### Pins added in M1

| Entry | Version | What it is |
| --- | --- | --- |
| `dawn_macos_arm64` | nightly `v20261210.185708` (Dawn `012d339b`) | The `macos-latest` Release asset of the same release: an arm64 static `libwebgpu_dawn.a` with the Metal backend, 12 MB. SHA-256 `ff7ee92d…a2c813` equals the digest GitHub publishes. It was built on macOS 26 (`minos 26.0`), which is why the deployment target is 26.0 for now (D-32). |
| `dawn_windows_x64` | nightly `v20261210.185708` (Dawn `012d339b`) | The prebuilt Release static library from the google/dawn GitHub release. Nightlies are unsigned and best-effort, and GitHub could remove the asset; the SHA-256 would then fail loudly. Every Windows configuration links it, so the CRT is forced to `/MD` (`MultiThreadedDLL`). |
| `freetype` | 2.15.0 | Built from source, with zlib, bzip2, PNG, HarfBuzz and Brotli off. |
| `harfbuzz` | 15.2.0 | Built from source as one unit. |
| `stb` | commit `6b5799ba` | Only `stb_image_write.h`. |

Not pinned: the three D3D shader-compiler DLLs Dawn loads at run time (`dxcompiler.dll`, `dxil.dll`, `d3dcompiler_47.dll`). The build copies them from the Windows SDK `Redist/D3D/x64`; set `SCX_D3D_REDIST_DIR` to use another folder. The MSVC and SDK versions are not pinned either.

Third-party code stays out of lint: `third_party/` and `build/` are skipped by the lint file list and by clang-tidy's header filter. The bundled font is Inter 4.1 under the SIL OFL 1.1 (`assets/fonts/Inter-OFL.txt`).

On macOS nothing needs copying: Dawn links the Metal, IOSurface, QuartzCore, Cocoa, IOKit and Foundation frameworks. The Mac build needs Xcode's command line tools (AppleClang), CMake 4.4 and Ninja. `CMakeLists.txt` enables `OBJCXX` on Apple, and `scx-mac` and `scx-gpu` build their `.mm` files with `-fobjc-arc`.

clang-tidy skips sources written for the other operating system (`platform-win/`, `platform-mac/`, `*_win.*`, `*_mac.*`) and prints their paths: they include headers that exist only there. Each platform's CI job lints its own; clang-format and anti-slop-cpp still check every file.

**Floating point (D-58).** Every clang build (macOS and the Emscripten build) compiles with `-ffp-contract=off`: set in the top `CMakeLists.txt`, and again in `third_party/CMakeLists.txt`, which clears the directory's options, so Yoga, HarfBuzz and FreeType get it too. Clang's default (`on`) fuses `a*b+c` into an FMA on arm64, which would make layout and paint floats differ from Windows. MSVC x64 (SSE2, default `/fp:precise`) does not fuse, and has no flag to set. No fast-math flag is allowed anywhere (rule C).

`SCX_GPU_ADAPTER=warp` (Windows only) makes `scx-hello-window` use the D3D12 software adapter. CI caches `build/<preset>/scx-downloads` keyed on the hash of `deps.lock.json`. That folder holds only the archives as downloaded, and each configure checks their SHA-256 again. Unpacked and patched sources are in `_deps`, which no workflow caches, so a changed patch needs no new key.

## macOS export list (D-58)

Every macOS executable is linked with `-Wl,-exported_symbols_list,cmake/macos-exports.txt`, which lists only `_main`. Without it the V8 executables export about 47,000 symbols, and dyld spends about 25 ms on their export trie and weak binds at each launch. The flag is added to `CMAKE_EXE_LINKER_FLAGS` in the top-level `CMakeLists.txt`, after `third_party`, so it reaches our executables and no library. Nothing in the repo looks up symbols in the executable by name (the one `dlsym` call, in `scx-bench-mac`, asks the system frameworks). If you add a plugin or callback that must be found by name, add its symbol to the list. Check with `nm -gU build/<preset>/bin/<exe>`: it prints only `_main`. A change to the list does not relink by itself; touch the executable's sources or delete it.

## CI and the macOS E2E

`bun run test:e2e` (`tools/e2e/run.ts`) runs the E2E files in parallel (on a developer machine at most 8 at once and no more than half of the logical cores, D-69), then the files that must have the machine to themselves (they measure speed or memory, send input or count frames) one at a time; the list with the reasons is in that file, and `bun test tools/e2e/<file>` runs one file on its own. CI builds, lints, runs `bun run test:e2e` and builds the release presets of that OS (build only) on both runners. On Windows these are the three jobs `check`, `lint` and `release`; on macOS they are one `check` job (`.github/workflows/native.yml`). The macOS arm64 runner is a virtual machine with a paravirtualized Metal device: [actions/runner-images#14836](https://github.com/actions/runner-images/issues/14836) (October 2026) reports Metal workloads running cleanly on `macos-15` and `macos-26` arm64, and GitHub reproduced a related fault there (a process that exits with GPU work in flight can fault the shared GPU channel; the e2e run waits for its last frame's readback, so it does not do that). [#7085](https://github.com/actions/runner-images/issues/7085) (2023) closed "GPU passthrough (Metal)" as not possible, and is older than that report. There is no software adapter on macOS, so if a runner ever has no Metal device the job fails loudly with "no GPU adapter" instead of passing. Whether the runner can create the device was researched from those issues and not run: this change was not pushed to CI.

## V8 (D-28)

`.github/workflows/v8.yml` builds `v8_monolith` and publishes it. V8 is never built in the app build.

The workflow pins depot_tools to one commit (`DEPOT_TOOLS_COMMIT` in the file) and bootstraps it once, with its self-update off (`DEPOT_TOOLS_UPDATE=0`). On Windows the depot_tools steps run in `cmd.exe`, as the Chromium and V8 Windows docs require, and use the runner's Visual Studio (`DEPOT_TOOLS_WIN_TOOLCHAIN=0`). To move to a newer depot_tools, change the commit. V8 16.0.141.13's build files hardcode Windows SDK 10.0.28000.0, which the `windows-latest` image (Visual Studio 18, SDK 10.0.26100) lacks, so the workflow installs that SDK component first. The build also sets `use_allocator_shim=false`, `use_partition_alloc_as_malloc=false` and `v8_enable_partition_alloc=false` (PartitionAlloc does not compile against Apple's libc++ with its shim, or with clang-cl on Windows).

1. Open Actions, choose **v8**, and press **Run workflow**. The `v8_tag` input defaults to 16.0.141.13, the V8 in Chrome Stable 160.0.8195.19 (chromiumdash `fetch_version` reports it as `v8_version`). Use another tag if you need one.
2. Wait for both jobs (macOS arm64 and Windows x64). The `publish` job creates the release `v8-<tag>`. It fails if that release already exists, so a published file never changes under its hash.
3. The release has `v8-<tag>-macos-arm64.tar.gz` and `v8-<tag>-windows-x64.tar.gz`, each with `include/`, `lib/`, `args.gn` and `SHA256SUMS`. The release notes and the job summary list the SHA-256 of each archive.
4. In `deps.lock.json`, give each platform its own entry (`v8_windows_x64`, `v8_macos_arm64`) with the `url` and `sha256` taken from the release and a `provides` list. Do not guess a hash. `scx_dependency` stays flat: `third_party/CMakeLists.txt` picks the entry for the host.

### Pins added in M3a

| Entry | Version | What it is |
| --- | --- | --- |
| `v8_windows_x64` | `16.0.141.13-b2` | `v8_monolith.lib` (265 MB), archive 47 MB, SHA-256 `b021c398…c828b130`. `/MD`, `_ITERATOR_DEBUG_LEVEL=0` (1425 `MD_DynamicRelease` directives, no `MT`, `MDd` or `MTd`), so it links with the Release Dawn and every Windows preset. |
| `v8_macos_arm64` | `16.0.141.13-b2` | `libv8_monolith.a`, archive 21 MB, SHA-256 `7452d317…b6853`. Built on the runner against Apple's libc++. Not linked on the Windows machine; the macOS CI job is its first link. |

An entry may list `"provides"`: paths that must exist after unpacking. `scx_dependency` fails and names the missing ones, so a release whose layout changed under the same name is caught at configure time (failure 8 in `cmake/Deps.cmake`).

`third_party/CMakeLists.txt` turns the entry into the imported target `scx::v8`: V8's headers as system headers, `V8_COMPRESS_POINTERS` and `V8_COMPRESS_POINTERS_IN_SHARED_CAGE` (the archive was built with them, and a header that disagrees corrupts objects silently), and on Windows `winmm dbghelp shlwapi ws2_32 advapi32 user32 ole32 bcrypt`. On macOS no extra system library or framework is needed: `libv8_monolith.a` links against Apple's libc++ and libSystem with nothing added (checked on macOS arm64 with AppleClang, Debug and Release; `scx-js-run "1+1"` runs). The Dawn frameworks the executables already link cover the rest.

**V8 and Dawn both contain Abseil's `zone_info_source.obj`**, so an executable that links both fails with LNK2005. On Windows the configure step copies `v8_monolith.lib` to `build/<preset>/third_party/v8_monolith_trimmed.lib` without that one member (`lib /REMOVE:`) and links the copy. Dawn's copy is the one that stays; the two are the same Abseil file. `/FORCE:MULTIPLE` was rejected because it would also hide the next real duplicate. On macOS there is no duplicate error and nothing is trimmed: both archives still hold a `zone_info_source` member (`zone_info_source.o` in V8, `zone_info_source.cc.o` in Dawn), but ld64 only pulls an archive member to satisfy an undefined symbol, so it takes one copy and links without a duplicate-symbol error or warning. No `-multiply_defined` or `-flat_namespace` is used. If a later V8 or Dawn makes both members get pulled, trim a copy with `libtool`/`ar -d` the way Windows does.

### Targets added in M3a

`scx-js` (the engine-agnostic interface), `scx-js-host` (the Host bridge and the Session that drives the frame order), `scx-js-v8` (V8 behind that interface), `scx-js-jsc` (JavaScriptCore behind it, macOS only), `scx-js-run` (the test executable, linked to whichever backend the preset chose), `scx-bench-mac` (macOS only: window and pixel sampler of the benchmark harness), `scx-runtime` (the globals and the timer queue every JS host installs), and the executables `scx-app` (runs any bundle), `scx-cards-solid`, `scx-hello-solid` and `scx-stress-daw`. The JS side of a Solid app (`JsAppSpec`, `scx::run`, the driver of the frame loop) is part of `scx-runner`. The examples' JS bundles are built by a CMake custom command that runs `bun packages/solid/bundle.ts` into `build/<preset>/bundles/`; `bun install` must have run.

`bun run test:build` also covers the lock entries: the real `v8_*` entry for the host OS downloads, verifies and provides its `include/v8.h` and library (a download of 21 to 47 MB), and a fixture covers a `provides` list that the archive does not satisfy. A `pending-ci` entry still fails with its own message; a fixture covers it, because no real entry is pending any more.
