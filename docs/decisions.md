# Decisions

The settled decisions for this project. Agents follow these and do not reopen them without the user's approval.

How to use this file:
- Before you design or plan anything, read this file.
- When the user makes a new decision, add it as the next numbered entry. Keep the entry short: the decision, why, and what was rejected.
- When something is unclear or not covered here, ask the user instead of assuming. Record the answer here.
- To change a decision, mark the old entry "Superseded by D-NN" and add a new entry. Do not delete entries.

## Product and scope

**D-01. Native GPU-drawn UI, no webviews.** (2026-12-07)
The engine draws its own UI on the GPU, like Rune and GPUI. Rejected: system webviews (WKWebView, WebView2, Saucer) and CEF, because the user wants the app as close to native as possible.

**D-02. Standalone engine in this repository.** (2026-12-07)
The engine is a framework here. The first app on it is the DAW (https://github.com/jhomra21/daw-browser-convex), which adopts it later.

**D-03. Working name `scx`.** (2026-12-07)
`scx` is the C++ namespace and target prefix, `@scx/*` the npm scope. It is a placeholder, to be renamed before the first public release.

**D-04. Platforms: macOS and Windows as full targets from the start.** (2026-12-07)
Both platform layers (Cocoa and Win32: windows, input, IME, menus, dialogs) are built together, so the platform interface does not drift toward one OS. Each phase exits on both. Linux comes later. The user chose this for the long term, accepting roughly twice the platform work per phase.

**D-05. macOS 14 or newer, Apple Silicon only.** (2026-12-07)
No Intel Mac builds. The minimum version is changed by D-32.

**D-06. Test machines.** (2026-12-07)
The user's Windows machine (this checkout) and the linked Mac, "Juan's MacBook Pro" (T3 environment `53c8f144-b894-4f1d-8012-5bb7cd77d791`), are both available for building and testing.

## Rendering and runtime

**D-07. Solid 2 drives the engine through `@solidjs/universal`.** (2026-12-07)
Solid builds a retained element tree in C++, not the DOM.

**D-08. Both a Solid API and a C++ API; Solid first.** (2026-12-07)
A public C++ builder API mirrors Rune's syntax and is used for components and tests. Both APIs write the same tree changes, so the engine has one mutation path. Solid is the main way to write apps.

**D-09. The browser runs the same engine as WASM on a WebGPU canvas.** (2026-12-07)
Desktop and web render identically. Rejected: a separate DOM renderer.
Reconfirmed 2026-12-08 after comparing it with keeping the browser a normal Solid DOM app (two sets of views) and the React Native Web model (one set of views, two backends). This is how Rune's web target works: the same views, layout, glyph atlas and shaders compiled to WASM, drawn on one canvas, with ARIA mirrored for screen readers. The existing DOM web app is replaced, not kept alongside. Rune also falls back to WebGL2 when WebGPU is missing; whether we need a fallback is not decided.

**D-10. Hidden DOM helpers are allowed in the browser, and nothing else.** (2026-12-07)
The WASM host may use one hidden text input for IME and keyboard input, and a hidden accessibility mirror for screen readers. They live in the platform layer. All visible UI is drawn on the canvas.

**D-11. V8 is the desktop JS runtime, pinned, behind an engine interface.** (2026-12-07)
A small engine-agnostic C++ interface, in the style of React Native's JSI, wraps it. Only that layer includes V8 headers, so JavaScriptCore can replace it. Use V8 Fast API calls for synchronous reads and a startup snapshot for fast launch. The Phase 0 spike compares V8 with JavaScriptCore; if JavaScriptCore wins on frame time, startup and memory together, stop and ask the user. Rejected: Hermes and QuickJS (no JIT), Bun via N-API (adds a runtime).

**D-12. Tree changes are batched.** (2026-12-07)
Solid writes create, insert, set-property and remove operations into a shared buffer, and C++ applies each committed batch once per frame. The same protocol runs over V8 shared memory and WASM memory. Only reads are synchronous: layout measurement, hit-testing, focus and text selection. No native call per property change.

**D-13. One thread for the first version.** (2026-12-07) Superseded by D-23.
JS, layout and painting run on the main thread each frame, as in Rune. High-frequency values (meters, playhead) use live values and animation runs in C++, so they need no JS work per frame. A separate render thread can come later.

**D-14. Heavy work stays in C++.** (2026-12-07)
Layout, text, drawing, animation, waveforms and audio. JS holds app state and Solid's reactive updates.

**D-15. FreeType for glyphs on every platform.** (2026-12-07)
Identical text everywhere keeps headless PNG tests stable. Rejected: CoreText on Mac. Changed by D-73: HarfBuzz's raster library draws color glyphs, if an experiment passes. FreeType still draws all others.

**D-16. App views use shared engine primitives.** (2026-12-07)
`View`, `Text`, `Pressable`, `TextInput`, `ScrollView`, `VirtualList` and overlays, styled with typed style objects and design tokens. No CSS, Tailwind, Kobalte or DOM APIs in app views.

**D-17. Desktop services are typed C++ services, plus a minimal web subset.** (2026-12-07)
Storage, files, media and platform features sit behind typed interfaces, the way Rune exposes credentials, dialogs and media and runs background work off the UI thread. The desktop runtime provides only `fetch`, WebSocket and WebCrypto, which Convex and auth need. Rejected: re-creating browser APIs broadly, and embedding libnode.

## Testing

**D-18. Headless and end-to-end first.** (2026-12-07)
Every app can run headless: render to PNG, dump the element tree and drive it with scripted input, like Rune. Tests are end-to-end and leave repeatable artifacts. Isolated parts list their failure modes before code is written.

**D-19. Phase 0 performance limits.** (2026-12-07)
Slowest 1% of frames under 8.3 ms (120 Hz) with 30 moving meters and 2,000 clips; cold start under 150 ms; memory under 150 MB; 10,000 changes applied in under 1.5 ms. Revisit them once there are real measurements.

## DAW adoption

**D-20. The audio host stays a separate process for the first DAW release on the engine.** (2026-12-07)
It keeps the existing protocol and process isolation; meters and playhead arrive through shared memory. Linking audio in-process can be reconsidered later.

## Distribution

**D-21. Updater: Sparkle 2 on macOS, WinSparkle on Windows.** (2026-12-08)
Each is the standard native updater on its OS. They share one appcast feed format and one EdDSA signing key, so one release step produces the feed for both. `scx-shell` wraps them behind one updater interface, so app code is the same on both. Windows updates download and run a full installer. Rejected: Velopack everywhere (one cross-platform tool with change-only downloads, but less native on Mac: no native update window, an AppleScript admin prompt, `.pkg` instead of the usual DMG flow), and Sparkle plus Velopack (two pipelines and two feeds). Linux needs its own updater later.

**D-22. Code signing: Apple Developer ID on macOS, Azure Artifact Signing on Windows.** (2026-12-08)
The user signs as an individual in the US or Canada, which Azure Artifact Signing supports. It costs about $10 a month, needs no hardware token and signs from GitHub Actions under the user's own name. New releases show SmartScreen warnings until reputation builds; keep signing with the same identity. Rejected: EV certificates (since 2024 they no longer skip SmartScreen), OV certificates (cost more and need a hardware key), SignPath Foundation (not checked for eligibility). Agents never create, export or commit release signing credentials.

## Threading

**D-23. One thread first, with a planned render thread.** (2026-12-08)
Supersedes D-13. The first version runs JS, layout and painting on the main thread, as Rune does today. A render thread driven by the display refresh is a planned part of Phase 4, so meters, the playhead, scrolling and animation keep moving while JS is busy. This follows Rune's target two-thread design and how Flutter (UI and raster threads) and Chrome (main and compositor threads) work. From Phase 0, three rules keep the split cheap: painting reads only the engine's own tree, never JS state; all changes arrive only through the change buffer; live slots and animations are sampled by the engine, never pushed from JS. Rejected: a render thread in the Phase 0 spike (harder spike), and leaving it optional.

## Tooling

**D-24. Oxlint with anti-slop and a complexity limit for all JS and TS.** (2026-12-11)
`bun run lint` runs Oxlint 1.97.0 with `--deny-warnings`, the vendored anti-slop plugin (`tools/oxlint/anti-slop/`, all generic rules at error plus `oxc/no-accumulating-spread`), and `eslint/complexity` at error with `max` 10 and `variant` "modified" (a `switch` adds 1 regardless of its cases, so op-code dispatch isn't penalized). Oxlint and `@oxlint/plugins` are pinned to the same exact version. Bun has no built-in linter, so Oxlint is run through Bun. Do not suppress rules, lower severity, or add unsafe casts to pass lint. C++ linting was decided later, in D-25.

**D-25. C++ is linted with the same intent as JS and TS, under one command.** (2026-12-11)
`bun run lint` runs Oxlint for JS and TS, then anti-slop-cpp, clang-format and clang-tidy for C++. It runs every step even after a failure and exits non-zero if any step fails. LLVM is pinned at 23.1.7: installed with winget on Windows, and from Homebrew on macOS. (2026-12-20) Homebrew cannot pin a patch release and moved to 23.1.8, which has no win64.msi yet, so macOS takes Homebrew's 23.1.x and its CI step prints the version; Windows and Linux stay at exactly 23.1.7.
- **anti-slop-cpp** (`tools/lint/anti-slop-cpp/`): our own rules, in TypeScript on Bun over ast-grep's tree-sitter C++ parser. It carries the JS rules into C++. Complexity uses the same McCabe metric and settings (max 10, modified), with each lambda scored on its own. It also covers readable spacing (with autofix), `SAFETY:` comments on casts, no chained casts, no `void*` or `std::any` in contracts, no `typeid` or `dynamic_cast`, no copying accumulators, and no gMock. JS rules with no C++ meaning are listed as not ported in its README.
- **clang-format:** Google base style, 100 columns.
- **clang-tidy:** curated checks with warnings as errors; every disabled check has a reason in `.clang-tidy`.
- **Naming:** functions, methods and variables in snake_case, mirroring Rune's builder syntax (`el().key("knob").on_press(...)`). Types are CamelCase, constants `kName`, and private members end with `_`.
- **Compile database:** clang-tidy needs `build/compile_commands.json`, so lint fails on real C++ until a CMake build exists.
- **Rejected:** cppcheck (overlaps clang-tidy), Semgrep (Python and weaker C++ support), lizard as a dependency (it was used once to cross-check the complexity counter), and clang-tidy's experimental custom checks (they can't see comments or blank lines).

## Phase 0

**D-26. Phase 0 runs as five milestones, each linted, verified and committed before the next.** (2026-12-11)
M0 skeleton (CMake presets, `deps.lock.json`, CI lint workflow, `.gitattributes` for LF line endings), M1 window (Cocoa and Win32 windows drawn by Dawn: a rounded rectangle and a line of text), M2 tree (change buffer, C++ tree, Yoga, minimal Rune-style builder, headless PNG and tree dump), M3 JS (`scx-js`, V8, JavaScriptCore on macOS, `@scx/solid` on Solid 2), M4 measure (stress test, stall test, WASM in Chrome, `plans/spike-report.md`). The V8 versus JavaScriptCore comparison runs on macOS only, because Windows has no system JavaScriptCore; Windows uses V8.

**D-27. Windows toolchain: Visual Studio Build Tools 2026, CMake, Ninja.** (2026-12-11)
VS Build Tools 18.13.0 (MSVC with the C++ workload and Windows SDK), CMake 4.4.4 and Ninja 1.13.2, installed with winget, alongside LLVM 23.1.7 (D-25). Rejected: Build Tools 2022.

**D-28. V8 is built by GitHub Actions and published to this repository's Releases.** (2026-12-11)
A workflow builds a pinned `v8_monolith` for macOS arm64 and Windows x64 with GN, as the plan describes, and the CMake build downloads it by SHA-256. Rejected for the spike: local V8 builds on each machine (hours and 30 to 50 GB each), and community prebuilt binaries (untrusted).

**D-29. V8 build settings for the spike.** (2026-12-11)
V8 16.0.141.13 (the version Chrome Stable 160 ships), built as a static `v8_monolith` with pointer compression on, i18n off and Temporal off (it needs a Rust toolchain). It links against the platform C++ library (`use_custom_libcxx=false`: MSVC's STL on Windows, Apple's libc++ on macOS), so the engine needs no Chromium toolchain. Consequence: the V8 sandbox is off, because V8 requires Chromium's hardened libc++ for it. The app runs only its own bundled JS, so the sandbox's protection against hostile scripts matters less than for a browser; revisit before running untrusted code. Embedders must define `V8_COMPRESS_POINTERS` and `V8_COMPRESS_POINTERS_IN_SHARED_CAGE`.

## Milestone M1

**D-30. Dawn comes from its official nightly GitHub release, as a prebuilt static library per platform.** (2026-12-11)
Each platform has its own `deps.lock.json` entry (for example `dawn_windows_x64`) pointing at the same release, `v20261210.185708`, built from Dawn commit `012d339b80be`, with a SHA-256. We use the Release library for every configuration, so Windows builds use the `/MD` CRT even in Debug (the Debug library is `/MDd` and 1.4 GB). These binaries are published by Dawn's GitHub Actions without a signature; the hash catches any change. Rejected: building Dawn from source, because its dependency fetch (gclient DEPS) cannot be hash-pinned. The D3D shader compiler DLLs (`dxcompiler.dll`, `dxil.dll`, `d3dcompiler_47.dll`) are copied from the Windows SDK and are not hash-pinned.

**D-31. M1 rendering conventions.** (2026-12-11)
- **Adapter:** the hardware adapter is preferred. The renderer falls back to the D3D12 WARP software adapter when there is none, and `SCX_GPU_ADAPTER=warp` forces it. Dawn's adapter-LUID extension is used because `forceFallbackAdapter` finds nothing on D3D.
- **Blending:** done in sRGB-encoded space on an 8-bit UNORM target, so `scx::Color` values reach the screen unchanged.
- **Screenshots:** read back the presented swap-chain texture.
- **Frame loop:** handles events, then draws one frame, paced by vsync (Fifo present).
- **Platform types:** the interface passes window handles as opaque `NativeWindow*` and `NativeInstance*`, so no OS headers leak into it.
- **PNG output:** a new `scx-image` library holds the PNG writer.

**D-32. macOS 26 or newer for now.** (2026-12-11)
This changes the minimum version in D-05; Apple Silicon only still holds. Dawn's prebuilt macOS library (D-30) is built for macOS 26 (`minos 26.0`). Linking it for macOS 14 printed about 570 linker warnings, and it may call APIs that older versions lack. The deployment target is 26.0 until the engine is validated. After that, support for older macOS versions is planned work, most likely with our own Dawn build. Rejected for now: building Dawn ourselves for macOS 14, and keeping macOS 14 with an untested prebuilt.

**D-33. Platform scope of M1 checks.** (2026-12-11)
- **clang-tidy:** checks only the sources the current OS compiles. Files written for the other OS (`platform-win/`, `platform-mac/`, `*_win.*`, `*_mac.*`) are skipped and listed in the output, because they have no compile command there. clang-format and anti-slop-cpp still check every file on both OSes, and CI runs clang-tidy on both, so every file is covered by one job.
- **Software GPU fallback:** the D3D12 WARP fallback in D-31 exists only on Windows. macOS has no software adapter, so macOS E2E needs a real Metal device: the Mac locally, and the hosted arm64 runner in CI.

## Milestone M2

**D-34. Change-buffer details fixed in M2.** (2026-12-11)
These fill in what the plan's section 2 left open. Plan section 2 "Wire details fixed in M2" has the full list.
- **Node ids:** the root is id 1, and writers allocate from slot 2. An id is a 24-bit slot plus an 8-bit generation, with at most 262,144 nodes. A destroyed id reads as stale, not unknown.
- **Frame numbers:** `frameSeq` must strictly increase.
- **Missing COMMIT:** ops with no COMMIT stay pending; this is not an error.
- **Chunks:** each flushed chunk carries its own string arena, so string offsets are relative to that chunk. Rejected: one shared arena, which the JS writer would have to track across native calls.
- **Text:** a text element takes only `CREATE_TEXT` children, its content is their concatenation, and it is a layout leaf.
- **Ops stored or ignored for now:** LISTEN and BIND_LIVE are validated and stored. ANIMATE and COMMAND are validated and then ignored until their milestones.
- **Size props:** `width` and `width_percent` (and the height pair) are one group, so the last write wins.
- **Flex shrink:** the default is Yoga's 0, not CSS's 1.

**D-35. M2 engine structure.** (2026-12-11)
- **Schema:** `schema/props.json` and `schema/ops.json` generate `engine/tree/include/scx/tree/schema.h` and `schema/generated/schema.ts`, which are checked in. `bun run schema:check` fails CI when they are stale.
- **Layout:** lives inside `scx-tree` for now, not a separate `scx-layout`.
- **Draw order:** `gpu::Scene::runs` gives the order across rects and glyphs, so a rect can cover text. An empty list keeps M1's order (all rects, then all glyphs).
- **Offscreen rendering:** `Renderer::create_offscreen()` draws headless frames to a BGRA8 texture.
- **Checked indexing:** `scx::nth` (it throws `std::out_of_range`) is the project's checked indexing, which satisfies clang-tidy's container-access check without turning it off.
- **Testing:** `scx-ops-replay` replays binary op scripts, which `tools/e2e/ops.ts` writes, so every decoder failure case is tested end to end.

**D-36. V8 build workflow settings added to D-28 and D-29.** (2026-12-11)
- **PartitionAlloc off:** `use_allocator_shim=false`, `use_partition_alloc_as_malloc=false` and `v8_enable_partition_alloc=false`. V8 therefore never replaces the embedder's `malloc` or `operator new`. With the shim on, it failed to compile against Apple's libc++ (visibility of `operator new`). PartitionAlloc itself failed with clang-cl on Windows (a `static_assert` on the page metadata size).
- **Pinned depot_tools:** a single depot_tools commit, bootstrapped once with self-update off.
- **Windows shell:** the Windows steps run in `cmd.exe`, as Chromium's and V8's docs require.
- **Windows SDK:** the workflow installs Windows SDK 10.0.28000.0, which V8 16.0.141.13 hardcodes and the runner image lacks.
- **First release:** `v8-16.0.141.13` from run 48864235131. macOS arm64 took 21 minutes and Windows x64 2 h 47 min. V8's Windows library is built with Chromium's clang-cl against MSVC's STL.

**D-37. The repository is public, under the MIT license.** (2026-12-11)
`jhomra21/solid-c-plus-plus` is public, like Rune. As a result, anyone can download the V8 release (D-28) anonymously, just like Dawn and the other pinned dependencies, and GitHub Actions minutes are free. Third-party code keeps its own license: Inter is under the SIL OFL 1.1 (`assets/fonts/Inter-OFL.txt`), and Dawn, V8, FreeType, HarfBuzz, Yoga and stb keep theirs. Rejected: staying private and adding token-based downloads to `scx_dependency` and CI, and a separate public repository just for the V8 archives.

**D-38. Head-to-head benchmark against Rune.** (2026-12-11)
- **What we port:** Rune's `examples/hello` (the "Lights off" / "Lights on" label above a switch), as `examples/rune-hello`. It must look the same: identical layout rects, and pixels within a stated small tolerance. Rune rasterizes text with skrifa and zeno, and we use FreeType, so exact pixels are not expected.
- **When:** the static `off` and `on` scenes come first. Press and the spring animation follow when input and motion land.
- **Two scx variants, reported separately:** the C++ builder, and Solid on V8.
- **Metrics:**
  - memory, as the private working set, read the way Rune's `examples/hello-floor/measure.ps1` reads it;
  - launch time, from process start to the first presented frame;
  - binary size, counting everything the app must ship;
  - idle CPU.
- **Setup:** both projects use release builds, on the same machines. Rune is built from a pinned commit with the Rust toolchain installed via rustup, on Windows and on the Mac.
- **Reporting:** every result, wins and losses alike.
- **Candidate win:** memory on NVIDIA. Dawn has a Direct3D 11 backend, which Rune's wgpu lacks, and Rune's own README estimates that Direct3D 11 would cut its hello on an RTX 3080 Ti from 69.6 MB to about 36 MB.
- **Known gap:** idle CPU needs on-demand redraw first; our loop currently presents every vsync.

**D-39. Benchmark harness and the first baseline (Windows, RTX 5070 Ti).** (2026-12-11)
- **Harness:** `tools/bench` measures from outside the app, so neither app has any measuring code in it.
  - Memory is the private working set, read 8 s after start, the way Rune's `hello-floor/measure.ps1` reads it.
  - Launch time comes from PresentMon (pinned and hash-checked), from process creation to the first frame on screen.
  - Idle CPU is the process CPU time over 10 s.
  - Binary size counts every shipped file.
- **Launch-time gap:** Rune's default `hello` draws its first frames with its CPU renderer (`RUNE_CPU_FIRST=auto`) and moves to the GPU later. PresentMon sees only GPU presents, so Rune's default launch time is unknown for now. `RUNE_CPU_FIRST=off` is measured and labeled. To compare launch times fairly, Rune's default path will get an external method: sampling the window's pixels.
- **Baseline:** the medians below are not yet a fair comparison: scx ran `hello-window` at 800x500 points, against Rune's `hello` window at 420x400 points.

  | | Rune hello | scx hello-window |
  | --- | --- | --- |
  | Private working set (MB) | 56.6 | 91.9 |
  | GPU dedicated memory (MB) | 31.8 | 58.9 |
  | Idle CPU (CPU ms per s) | 0 | 68.7 |
  | Presents in 10 s idle | 0 | 1652 |
  | Shipped size (MB) | 39.65 (1 file) | 30.3 (4 files) |
  | Launch to first frame (ms) | 234 GPU-first | 346 |
- **Mac:** Rune's `hello` uses 26 MB phys_footprint, and its stripped binary is 34.4 MiB.

**D-40. Rendering and the first port of a Rune app.** (2026-12-11)
- **Draw on demand:** the platform loop blocks in the OS wait (`MsgWaitForMultipleObjectsEx` on Win32) and draws only after a resize, an expose, a tree change or `invalidate()`. An idle window costs no CPU and presents nothing, the same as Rune.
- **Backend and shader compiler:** `Renderer::create` takes `GpuOptions { backend, compiler }`, also set through `SCX_GPU_BACKEND=d3d11|d3d12` and `SCX_D3D_COMPILER=fxc|dxc`. FXC (`d3dcompiler_47.dll`) is the default D3D12 shader compiler, so `dxcompiler.dll` and `dxil.dll` are no longer shipped. DXC is available as an opt-in build (`-DSCX_D3D_DXC=ON`).
- **Schema:** new `font_weight` and `line_height` props. `FontEngine` loads several faces and picks one by weight. Inter SemiBold is byte-identical to Rune's copy, under the same OFL.
- **`examples/rune-hello`:** the port of Rune's `hello`.
  - **Window size:** the live window is 420x400 points, because winit clamps Rune's window up to `DEFAULT_MIN_SIZE`. `--snap` captures are 320x200 for both apps.
  - **Visual match:** layout and colors match Rune's captures, rects within 0.25 pt and fills within 2 per channel. Text pixels differ, because FreeType and skrifa/zeno rasterize differently.
- **Benchmark results (RTX 5070 Ti, 420x400 points):** `artifacts/bench/compare-rune-hello.md` has the full table.
  - **D3D11 beats Rune** on private working set (31.8 against 56.5 MB), GPU memory (16.6 against 31.8 MB) and peak working set (76.5 against 117.5 MB).
  - **D3D12 loses on memory** (67 MB working set, 42.3 MB GPU memory).
  - **Both backends win on shipped size** (16.87 MB in 3 files, against 39.65 MB).
  - **Idle is a tie:** zero CPU and zero presents for both.
  - **Launch time is lost by a lot:** Rune's default draws its first frame with its CPU renderer and shows the label about 23 ms after start. scx needs 179 ms on D3D11 and 273 ms on D3D12.

**D-41. Direct3D 11 is the default on Windows, and launch work starts with GPU startup.** (2026-12-11)
- **Default backend:** D3D11. It drew the same pixels as D3D12 while using half the memory, and it launched faster on the RTX 5070 Ti (D-40). D3D12 stays available through `SCX_GPU_BACKEND=d3d12` and `GpuOptions`. Still to check: an Intel integrated GPU, where Rune's published ladder shows D3D12 as the cheaper API. If our own measurement there agrees, the default may become a per-adapter choice.
- **Launch time:** we first profile and cut GPU startup. That covers device creation, shader compilation, pipeline creation, the font load and the first present, using cached compiled shaders and a background start where that is safe. Drawing a first frame on the CPU, as Rune does, is decided later from those measurements. Rejected for now: building a CPU rasterizer straight away, and accepting the launch loss.

**D-42. How launch time was cut on Windows.** (2026-12-12)
- **GPU selection:** the GPU is named by its LUID, falling back to Dawn's own enumeration. Dawn no longer enumerates every GPU, which loaded the second GPU's driver too: on this machine, the AMD integrated GPU's. That cut 30 to 43 ms and about 15 MB of working set. Rune picks its adapter through DXGI in the same way.
- **Shader cache on disk:** `%LOCALAPPDATA%\scx\cache`.
  - The key is the Dawn pin, the backend, the compiler, the adapter and the driver.
  - Each file carries a checksum and is written atomically. If the file is corrupt or the directory is not writable, scx compiles the shaders again.
  - On a warm start, pipelines take 1.3 ms instead of 12 ms.
- **Background GPU startup:** a worker thread (`RendererStart`) creates the device and pipelines from data it owns, and is joined before first use. Painting stays on one thread (D-23). `SCX_GPU_STARTUP=sync` runs the same steps inline.
- **Window reveal:** the window is created cloaked and uncloaked after the first frame, with DWM transitions off. This avoids both the white flash of showing early and the fade-in of a plain late show.
- **Startup trace:** `SCX_TRACE_STARTUP=1` prints the time each startup step took.
- **Rejected:** Dawn's `skip_validation` toggle, which made no measurable difference.

Results on the RTX 5070 Ti at 420x400 points, against Rune `hello`:

| | Working set | GPU memory | Launch |
| --- | --- | --- | --- |
| scx D3D11 | 16.9 MB | 14.9 MB | 141 ms |
| scx D3D12 | 47.4 MB | 41.8 MB | 216 ms |
| Rune | 56.5 MB | 31.8 MB | 23 ms default (CPU first frame), 214 ms GPU-first |

On D3D11, the driver loading the device takes about 110 ms, so 141 ms is close to the floor for a GPU-drawn first frame. Beating Rune's 23 ms needs a CPU-drawn first frame, which is still deferred (D-41).

## Milestone M3

**D-43. M3a: the JS bridge on V8, and Solid 2.** (2026-12-12)
- **Libraries:**
  - `scx-js`: the engine-agnostic interface.
  - `scx-js-host`: the Host bridge and the Session that keeps the frame order. It has no V8 dependency, so JavaScriptCore (M3b) reuses it.
  - `scx-js-v8`: the V8 backend.
  - `scx-js-app`: the code the Solid examples share.
- **Solid versions:** `solid-js` 2.0.5 and `@solidjs/universal` 2.0.5, both npm `latest`, plus `babel-preset-solid` 2.0.0-rc.2, all pinned exactly. The `babel-preset-solid` that compiles for Solid 2 exists only as a release candidate, on the npm tag `next`; `latest` (1.9.x) compiles for Solid 1. Revisit when 2.0 is final.
- **Bundling:** a Bun plugin runs Babel, because Bun's transpiler cannot emit Solid's universal JSX. vite-plugin-solid splits the work the same way.
- **Duplicate Abseil code:** V8 and Dawn both contain Abseil's `zone_info_source.obj`, so the link fails with LNK2005. Configure removes that one member from a copy of `v8_monolith.lib`; the pinned archive stays unchanged. Rejected: `/FORCE:MULTIPLE`, which would also hide future real duplicates.
- **Host interface:**
  - Hosts call the app through `scxApp.*` globals and pass launch options as `scxLaunch`.
  - An optional `__scx_frame` runs at the start of each frame.
  - V8 out-of-memory and fatal errors print one JSON line and exit with status 70.
  - `@scx/solid` has its own UTF-8 encoder, because bare V8 has no `TextEncoder`.
  - Solid's empty-text markers stay on the JS side and are never sent to the engine.
- **Results on Windows:** each Solid example's tree, with ids stripped, equals its C++ twin's, and its pixels equal the twin's exactly, on hardware and WARP, at 1x and 2x. Ids differ because Solid creates a parent before its children.
- **Cost of Solid on V8 vs the C++ `rune-hello` on D3D11:** +2.7 MB private working set (19.4 against 16.7 MB), launch +6 ms (150 against 144 ms), and shipped size 45.19 against 16.92 MB. The executable grows from 12.6 to 42.1 MB, plus an 84 KB bundle. JS startup (V8 init, isolate, context, bundle eval) takes about 7 ms in total.
- **Against Rune `hello`:** the Solid version uses less memory (19.4 against 56.5 MB) and launches faster than Rune's GPU-first path (150 against 214 ms). It loses on shipped size (45.19 against 39.65 MB) and on launch against Rune's CPU first frame (23 ms).
- **Not handled yet:** infinite loops and out-of-memory are recorded, not handled. A watchdog comes later.
- **macOS (added later the same day):** V8 links with no extra system libraries or frameworks. ld64 loads only one of the two `zone_info_source` members, so the Abseil trim is needed on Windows only; revisit it if a future V8 or Dawn makes ld64 load both. On Metal, both Solid examples match their C++ twins. Stripped `mac-release` executables: `scx-rune-hello` 8.5 MB, `scx-rune-hello-solid` 42.8 MB. Rune's stripped `hello` is 34.4 MB.

**D-44. M3b: JavaScriptCore as the comparison backend on macOS, and V8 stays.** (2026-12-12)
- **Backend choice:** one build per engine, chosen by the CMake option `SCX_JS_BACKEND` (`v8`, the default, or `jsc`; presets `mac-debug-jsc`, `mac-release-jsc`, `spike-jsc`). `scx-js-jsc` is built on every Mac build so lint sees it, and Windows never touches it. Rejected: a runtime switch, which would link both engines into every binary.
- **Shared interface:** executables call `scx::js::backend` functions (`engine/js/include/scx/js/backend.h`) and never name an engine. `scx-js-run` moved to `engine/js-run`. `Runtime::inspectable()` is new.
- **JavaScriptCore limits, worked around in `scx-js-jsc`:**
  - JavaScriptCore drains promise reactions itself when the outermost API call returns, and the C API cannot hold them back. The backend defines `queueMicrotask` over its own queue and drains that in frame order. Promise reactions run one step earlier than on V8.
  - The C API has no heap limit. `--max-heap-mb` uses a watchdog thread that polls `phys_footprint` and exits with status 70, like V8. It limits the process, not the JS heap.
  - Unhandled rejections use the private `JSGlobalContextSetUnhandledRejectionCallback`. This is acceptable only because JavaScriptCore is not shipped; an E2E case fails if a later macOS removes it. Rejected: not detecting unhandled rejections on JavaScriptCore.
  - Detaching a buffer uses `ArrayBuffer.prototype.transfer(0)`. Strings use our own UTF-8/UTF-16 conversion, because `JSStringCreateWithUTF8CString` stops at NUL.
- **E2E:** every JS test file runs on both engines on macOS. The failure list gained items 12 to 17 (non-Error exceptions, value lifetime, buffer release after free, microtasks that never drain, unhandled rejections, string conversion).
- **Comparison (M3 Pro, release, busy machine; full tables in `plans/m3b-jsc-comparison.md`), rune-hello-solid V8 against JavaScriptCore:**
  - JS time per frame, p50/p95/p99: 5.7/23.2/77.0 against 29.6/43.6/83.7 us.
  - Start to first frame, median of 20: 150.6 against 134.1 ms. Almost all of the difference is loading the 44 MB V8 binary before `main` (34.5 against 9.3 ms).
  - Footprint at 8 s: 34.8 against 35.9 MB. Peak is about 220 MB for both and for the C++ twin, so it comes from the GPU stack.
  - Stripped size: 44.06 against 8.99 MB. JavaScriptCore ships with macOS.
- **Decision rule outcome: V8 stays.** Its p95 is better, not 15% worse, and JavaScriptCore wins startup only, not p99 or memory. Open: V8 is at the 150 ms startup line and not proven under it (the limit assumes a snapshot, which does not exist yet), and the 150 MB memory limit needs the M4 stress scene.
- **Devtools:** V8's inspector is in the pinned build, but our host does not serve it yet (Phase 6, D-73). JavaScriptCore is reachable from Safari through `JSGlobalContextSetInspectable` (`SCX_INSPECTABLE=1`, `--inspectable`), macOS only. Attaching Safari was not tried.
- **macOS bench backend:** a native helper `scx-bench-mac` samples pixels for launch (ScreenCaptureKit permission was already granted on this Mac). It reads memory as `phys_footprint` and its lifetime peak through `proc_pid_rusage` via `bun:ffi`. Rejected: a script-only backend, which cannot read `phys_footprint`.
- **bench:compare on the Mac (420x400 pt):**

  | | Footprint 8 s | Peak | Launch | Idle CPU | Shipped |
  | --- | --- | --- | --- | --- | --- |
  | Rune hello | 25.5 MB | 148.6 MB | 154.8 ms | 0.16 ms/s | 36.1 MB stripped |
  | scx rune-hello | 31.2 MB | 215.6 MB | 169.2 ms | 0.02 ms/s | 12.5 MB |
  | scx rune-hello-solid V8 | 34.8 MB | 219.3 MB | 301.9 ms | 0.01 ms/s | 60.55 MB |
  | scx rune-hello-solid JavaScriptCore | 35.9 MB | 219.9 MB | 158.7 ms | 0.13 ms/s | 12.75 MB |

  Not yet explained: V8's 302 ms pixel launch is twice its 151 ms startup trace.
- **Known V8 risk:** `new ArrayBuffer(2**45)` kills the process (exit 133, a V8 fatal check), not a catchable error. The watchdog work must cover it.

**D-45. M4 runs as four milestones, and the V8 snapshot is built in M4.** (2026-12-12)
- **Order:**
  - **M4a:** `examples/stress-daw`, native, on Windows and macOS. It includes the signal-driven and live-slot meter variants, the one-second stall test, and the 10,000-op batch timing.
  - **M4b:** the V8 startup snapshot, with cold start measured over 20 launches on both OSes.
  - **M4c:** the WASM build in Chrome.
  - **M4d:** `plans/spike-report.md`.

  Each milestone is reviewed and green in CI before the next starts.
- **Snapshot timing:** the snapshot moves from Phase 2 into Phase 0, so that the "under 150 ms with a V8 snapshot" exit criterion is tested as written.
- **User's choice.** Rejected:
  - deferring the snapshot to Phase 2 and reporting the criterion as carried over;
  - running the native and WASM work in parallel;
  - doing WASM first.

**D-46. M4a results, text caching, off-window culling, and the number the frame-time limits are checked against.** (2026-12-12)
- **M4a on Windows** (RTX 5070 Ti, D3D11, 1440x900 pt, 32,191 nodes): the frame's own work is 31.3 ms at p50, so the frame-time limits fail. The JS-time, 10,000-op batch (0.72 ms median), memory (116 MB) and zero-JS live-slot limits pass. A one-second JS stall freezes meters and the playhead for about 1,031 ms in both variants, the baseline Phase 4 must remove.
- **The cause is text.** Without labels, the frame's own work is 0.65 ms. Paint shapes all of about 20,000 labels again every frame, and draws the rows that are scrolled out of view.
- **User's decision: fix it in Phase 0, with two changes.** Rejected: caching text without culling, and recording the miss and leaving the fix to Phase 4.
  - **Cache shaped text.** An engine-owned, byte-budgeted LRU keyed by text, font face, pixel size at scale, and weight (this said that the wrap width joins the key when wrapping arrives; D-73 changed that). Each node keeps a handle and an epoch. The epoch is bumped on a font-face change, a scale change or a glyph-atlas reset.
  - **Cull per node in paint.** Skip a node's own drawing when its absolute box (parent offset, rect, `translate`, text ink bounds) is entirely outside the window. Keep walking its children, so children that overflow it or are translated into view still draw. Culling whole subtrees, and reusing GPU instance buffers across frames, wait for measurements after this.
- **Research:** `plans/research/text-cache-culling.md` covers Rune (source at 3b47d28), Zed GPUI, egui, cosmic-text/Iced, Skia, Blink, WebRender, Flutter and Slint. Rune keys its shaped-layout cache on text, style, scale and wrap width; it invalidates by a text epoch, purges glyphs on a scale change, and paint sets a per-node `visible` flag from the clip.
- **Frame-time limits are checked against the frame's own work:** JS, apply, layout, paint, GPU record and submit. Excluded is the wait for the screen (acquire, present, vsync), which is reported next to it. This follows Rune's perf monitor, which puts `DisplayLink`, `Acquire` and `Present` in a separate "Pacing" group (`crates/rune-perf-monitor/src/stages.rs`). It also follows the user's request to do as Rune does. Rejected: checking the full frame with vsync off.

**D-47. M4b: a V8 startup snapshot of the shared Solid runtime, kept for now.** (2026-12-12)
- **Bundle split:** the bundle is split in two. `scx-solid-runtime.js` holds Solid and the `@scx/solid` renderer and has no host access. Each app is a small separate script.
- **Snapshot tool:** the build tool `scx-js-snapshot`, built on the prebuilt `v8_monolith`, writes `scx-solid-runtime.snapshot` (593 KB) next to the bundle. The app's own script and `render()` run after the snapshot loads, because they touch native buffers. Rejected:
  - stubbing the host and snapshotting the whole bundle;
  - embedding the blob in the executable;
  - a lazy snapshot (488 KB, but no faster).
- **Our own header on the blob:** it records the build id, the external-reference ABI number, a hash of the source script and a hash of the blob's contents. We added it because V8 aborts the process when a snapshot comes from another build, and it accepts a stale code cache when the edited script has the same length.
- **Fallback:** a missing file means a silent fallback to evaluating the script. A refused or damaged file falls back with a `startup_image_refused` warning. `SCX_JS_STARTUP=snapshot|code-cache|none` picks the mode (the default is `snapshot`). The code cache is built and tested, but not shipped by default.
- **Known limit:** V8 cannot detect damage inside a blob whose checksum matches. Our hash covers disk damage and truncation.
- **ABI number:** the external-reference table is empty at ABI 1. The number must change whenever a native function is added to the snapshotted context.
- **Windows results (win-release, RTX 5070 Ti; median of 20 launches to the first frame, no snapshot against snapshot):**

  | App | No snapshot | Snapshot |
  | --- | --- | --- |
  | rune-hello-solid | 136.5 ms | 136.2 ms |
  | hello-solid | 162.5 ms | 162.0 ms |
  | stress-daw | 282.6 ms | 276.4 ms |

  The snapshot saves about 1 ms of JS time, which the GPU startup running alongside hides. It costs about 0.6 MB of memory and adds 0.56 MB to the shipped size.
- **150 ms limit:** `rune-hello-solid` passes. `hello-solid` and `stress-daw` fail because they start the GPU without the worker thread from D-42 (`hello-solid`), or start it late (`stress-daw`). JS is not the cause.
- **User's choice:** keep the snapshot, measure it on the Mac, and decide again in the spike report with both platforms' numbers. Rejected: dropping it now, and keeping it without the Mac check.
- **Mac results (added the same day; M3 Pro, mac-release; median of 20 warm launches, snapshot against none):**

  | App | Snapshot | None |
  | --- | --- | --- |
  | rune-hello-solid | 142.6 ms | 143.8 ms |
  | hello-solid | 147.7 ms | 150.2 ms |
  | stress-daw | 235.3 ms | 237.1 ms |

  - **Saving:** 1 to 2.5 ms, inside the run-to-run noise of about 10 ms. The code cache did as well.
  - **What decides startup on the Mac:** window creation (60 to 76 ms), loading before `main` (about 31 ms), and an unexplained gap of about 30 ms between the scene being built and the first frame.
  - **First launch of a freshly built binary:** it spends about 500 ms before `main`. A copy of the binary at a new path shows the same, and its second launch takes 33 ms, which points to macOS checking a new file. This is unconfirmed, and it matters for real first launches after install.
  - **150 ms:** passes on the median for the two small apps, and is borderline at p95.
**D-48. Text cache and per-node culling: results.** (2026-12-12)
- **Stress scene on Windows** (win-release, RTX 5070 Ti, windowed, Fifo, 2,000 frames). `work`, p50/p95/p99:

  | Meters | Before | After |
  | --- | --- | --- |
  | Signal | 31.4 / 35.7 / 39.9 ms | 1.10 / 1.56 / 1.89 ms |
  | Live-slot | 30.9 / 33.1 / 38.8 ms | 0.97 / 1.39 / 1.72 ms |

  - `frame` is 6.04 ms at p50, which is this display's refresh interval.
  - Every Phase 0 frame limit now passes on `work` (D-46): signal p50/p95/p99, live-slot p99, JS p95, zero idle JS, and the 10,000-op batch.
  - Memory is 107.9 MB private working set (signals) and 87.2 MB (live), read from the counter by hand. The total working set is 152.5 MB.
- **Where the gain comes from:**
  - Caching alone (`--no-cull`) takes paint from 17 to 5 ms.
  - Culling cuts the glyph instances from 90,214 to 628, which removes most of the GPU record and submit time.
  - Paint still visits every node; that walk takes 0.66 ms.
- **Choices (worker's, accepted):**
  - **Budget:** an 8 MiB text-cache budget. A cyclic no-cull scan missed every time at 4 MiB.
  - **How far text reaches:** a text node counts as reaching the longer of its box and max advance × byte count, padded by the font's ink bounds and 2 px.
  - **Full atlas:** a glyph atlas that fills is emptied and the frame is painted once more, instead of failing with "atlas is full".
  - **Cache handle:** `shape()` returns a pointer that stays valid until the next font-engine call. Nodes hold a `TextRef` that `mark_dirty` clears.
  - **Rejected:** a GPUI-style per-frame cache swap, and a cache held only per node.
- **Open:**
  - A scene with more distinct visible lines than the budget holds would miss every frame.
  - The `bun run bench` memory read failed with a PresentMon ENOENT on this PC, so memory was read from the counter by hand.
  - macOS has not been measured after this change.

**D-49. GPU-first startup in every Solid example; browser tests use the installed Helium.** (2026-12-12)
- **GPU-first startup:** `hello-solid` and `stress-daw` now start the GPU on the worker thread first, the way `rune-hello-solid` does (D-42). They load the font and the JS while the GPU starts, create the window hidden, and show it after the first present.
- **Windows results (win-release, median of 20 launches to the first frame):**

  | App | Before | After |
  | --- | --- | --- |
  | hello-solid | 163 ms | 137 ms (passes 150 ms) |
  | stress-daw | 275 ms | 188 ms (fails) |

  `stress-daw` spends about 44 ms between the GPU being ready and the first frame, inside the app's setup. No mark covers that span yet.
- **PresentMon on this PC:** it starts, exits 0 and writes no CSV, for every app. It worked earlier the same day, and the harness has not changed. The harness now reports PresentMon's exit code, stderr and rights state instead of ENOENT. The likely cause is the machine's ETW state, which a reboot may clear.
- **Browser for the WASM work (user's instruction):** the only browser is the installed Helium (Chromium; 0.23.1.1 at `%LOCALAPPDATA%\imput\Helium\Application\chrome.exe`), driven over the Chrome DevTools Protocol. `puppeteer-core` or raw CDP is allowed. An environment variable may override the path.
- **Not allowed:**
  - downloading a browser (Playwright, Puppeteer, Chrome for Testing);
  - using Edge;
  - any dependency that fetches a browser when it installs.

  Browsers already on the machine stay.

**D-50. Whole-subtree culling, and Mac memory still open.** (2026-12-12)
- **Subtree bounds:**
  - Each node caches the reach of its own drawing and all its descendants' (`SubtreeBounds`). Any change that could alter it clears that node and its ancestors, and paint rebuilds only those paths. A rollback clears every restored path.
  - Paint applies a node's own translate, live or static, to its cached bounds, and skips a whole subtree that is off the window.
  - A child with a live-slot translate is left out of its parent's bounds, and its ancestors are always walked.
  - Each parent keeps its children's reach in one compact array.
  - **Rejected:** baking live translates into the cache (stale every frame), recomputing bounds every frame, unbounded bounds on a translated axis, and loading each child node (the bottleneck at 10,000 rows).
- **Results:** paint visits 702 nodes instead of 22,160, and every Phase 0 frame limit passes on both OSes. `work` p50/p95/p99, at most, over three runs each:

  | | Signal meters | Live-slot meters |
  | --- | --- | --- |
  | Windows (RTX 5070 Ti) | 0.53 / 0.83 / 0.97 ms | 0.45 / 0.69 / 0.81 ms |
  | Mac (M3 Pro, V8) | 0.44 / 0.61 / 1.35 ms | 0.34 / 0.74 / 1.40 ms |

  Live-slot p99 on the Mac was 4.13 ms before this change, and no Mac run now exceeds 2.69 ms.
- **Mac memory still fails:** phys_footprint at 8 s is 357 to 373 MB, against the 150 MB limit. A one-frame `--static` run is 145.5 MB.
  - About 187 MB of it is driver-side GPU memory that `MTLDevice.currentAllocatedSize` does not report (that reports 68 MB). It appears only while frames keep coming, and grows with the render-target size.
  - **Rejected, because none changed it:** ticking the device each frame, a persistently mapped upload ring instead of `QueueWriteBuffer`, and waiting on submitted work each frame. The Dawn staging-buffer explanation is disproven.
  - The per-frame pack vectors are now reused.
- **User's choices:**
  - **Driver memory:** compare first. Run a bare Metal clear loop (no Dawn) and Rune animating, both at 2880x1800, to see whether the driver memory is Dawn's, our renderer's or macOS's. Then decide whether to fix it or revise the target. Rejected: revising the target now, and digging further into Dawn first.
  - **Two drawables instead of three** (`SCX_MAX_DRAWABLES=2`, about 20 MB saved, off by default): measure acquire time and frame p99 under Fifo with 2 and with 3 before deciding. Rejected: turning it on now, and leaving it off without measuring.
- **Known engine issue, found here:** the same glyph can draw one level differently depending on where it sits in the glyph atlas. The atlas has 1 px of padding, and glyphs are sampled with filtering. The subtree E2E scene was changed to avoid it. The fix belongs in the engine: sample glyph texels exactly.

**D-51. Glyphs are read texel by texel, and the first layout of a scene runs on the GPU wait.** (2026-12-12)
- **Glyph reads:** the glyph shader reads the atlas texel under each pixel center with `textureLoad`, and no sampler. A glyph's pixels then cannot depend on its place in the atlas, because no filter weights are involved. The failure list is in `engine/gpu/README.md`. Rejected: keeping the filtered read and widening the padding, which only hides the rounding.
- **Not reproduced here:** the old filtered read showed no atlas-dependent difference on this PC (24 probe cases, D3D11 and D3D12). The CI difference in D-50 is therefore not reproduced; the new read removes the dependence by construction.
- **stress-daw startup:** the 44 ms gap was the first full layout, which shapes every label (about 47 ms). It now runs while the GPU worker starts. On win-release, 20 launches, median 191.6 to 151.9 ms, p95 199.8 to 155.7 ms. That is still just over the 150 ms limit.

**D-52. M4c: the engine as WASM on WebGPU in the browser.** (2026-12-12)
- **Toolchain:** Emscripten 7.0.5, pinned through an emsdk commit with its SHA-256 in `deps.lock.json` and installed into `build/emsdk` by `tools/build/emsdk.ts`. The WebGPU binding is emdawnwebgpu from the same Dawn release as the native pin (v20261210.185708), so native and web compile against one `webgpu.h`. Yoga, HarfBuzz and FreeType are built from source. Preset: `wasm-release`. Rejected: a separately versioned emdawnwebgpu, and Emscripten's older built-in WebGPU bindings.
- **Shape:**
  - `engine/wasm` holds the engine facade and its C exports, with `_wasm` platform files in `engine/gpu`.
  - The page awaits the WebGPU adapter and device and hands them to the module. Rejected: JSPI/Asyncify, and creating the device asynchronously in C++.
  - Fonts arrive as bytes fetched by the page. Rejected: Emscripten's in-memory file system.
  - The TS Host (`engine/wasm/web/wasm-host.ts`) builds its views over module memory on each `buffers()` call, so `@scx/solid` and the app bundles run unchanged. Rejected: copying ops across the boundary.
  - On the web, `present_frame()` is empty, because the browser presents at the end of the task.
  - There are no threads, so the page needs no COOP/COEP headers.
- **Browser driver:** raw CDP over Bun's WebSocket. It finds `SCX_BROWSER`, then Helium (D-49), and on Linux CI a system Chromium. Rejected: `puppeteer-core`.
- **Results on Helium 0.23.1.1** (Chromium 159.0.8154.58, headed, RTX 5070 Ti hardware adapter; software adapters are refused):
  - stress-daw `work` p50/p95/p99 is 0.60 / 0.90 / 1.10 ms for both meter variants, at about 131.6 Hz derived from rAF intervals. That passes the browser criterion (p95 under 8.3 ms) on `work` (D-46). `performance.now` resolution is 0.1 ms.
  - Tree dumps equal native's, with ids stripped, for `rune-hello-solid` (off, on and after the toggle) and for stress-daw frame 0.
  - Pixels read back from the engine's own render target equal native's exactly: 0 differing pixels.
  - Reading back through the canvas differs from native in about a quarter of the pixels, by up to 2 levels. That is Helium's anti-fingerprinting noise, so the E2E never compares through the canvas (`[canvas-readback]`).
- **Payload:** 2.29 MB raw, 0.85 MB gzip, 0.67 MB brotli (`scx.wasm` 612 KB brotli), against the Phase 2 target of under 3 MB. `--closure=1`, `-Oz` and LTO wait for Phase 2.
- **CI:** a new Ubuntu `wasm` job installs emsdk, builds the module and the site, and runs the E2E cases that need no GPU. Rendering, the comparison with native and timing run only on the developer machine.
- **Open:**
  - clang-tidy on the WASM-only C++ (`engine/wasm`, `_wasm` files): resolved the same day. `bun run lint` tidies them against the `wasm-release` compile database (`lint:wasm`) when it exists, and the wasm CI job installs the pinned LLVM and runs it. Locally, a missing database prints `skipped:`. With `SCX_WASM_COMPILE_DB_DIR` set, as in CI, it fails.
  - Untested: Google Chrome itself, Chrome on macOS or Linux, Safari, Firefox, and a hidden (throttled) tab.

**D-53. The Mac memory limit is measured above a bare Metal window, and three drawables stay.** (2026-12-12)
- **Comparison on the Mac (M3 Pro, a 2880x1800 px drawable, animating, phys_footprint at 8 s):**

  | Run | Footprint |
  | --- | --- |
  | Bare Metal clear loop (no Dawn, no scx) | 195 MB |
  | Bare Dawn clear loop | 197 MB |
  | Bare Dawn writing a buffer each frame | 273 to 291 MB |
  | scx stress-daw | 356 to 373 MB |

  - About 107 MB of driver-side graphics memory is macOS's own cost of an animating Metal layer, whatever its size.
  - About 72 MB comes from Dawn's `WriteBuffer` path when buffers are written every frame. The size of the write makes no difference, and draws alone add nothing.
  - About 65 MB is scx's own CPU memory: V8 is about 44 MB of it, the rest is label and node data.
- **User's choice on the limit:** on macOS, the 150 MB limit applies to scx's footprint minus that of a bare Metal window of the same size animating with CVDisplayLink and `nextDrawable` (195 MB at 2880x1800). Windows keeps the plain private-working-set reading. Today scx is about 161 MB above that baseline, which fails. Removing Dawn's upload cost would bring it to about 89 MB. Rejected: a fixed Mac-only absolute number, and judging the Mac on the static scene only.
- **User's choice on the upload cost:** investigate Dawn's `WriteBuffer` cost now, starting with a mapped buffer ring in a bare Dawn loop to isolate it, then fix scx if it helps. Rejected: leaving it for Phase 4.
- **Three drawables stay** (`SCX_MAX_DRAWABLES` stays off by default). With two, an unloaded frame waits about 15 ms for a drawable, so the app runs at 60 fps on a 120 Hz display (frame p50 16.4 ms against 8.0 ms). The saving is only 5 to 8 MB.
- **Open:** every Mac windowed run shows one 1-second acquire stall per run, with either drawable count. Not investigated.

**D-54. Per-frame data is written into mapped buffers on Metal.** (2026-12-13)
- **What:** on Metal with unified memory, the renderer writes the viewport, rect and glyph data into one `Vertex|Uniform|MapWrite` buffer per frame slot, with no `wgpuQueueWriteBuffer`. Any blit encoder per frame costs about 72 MB of driver memory there; the cause is unknown. Rune hit the same Metal blit cost and removed it the same way: it writes idle Shared buffers in place (its changelog, `2026-12-09-metal-zero-blit-texture-uploads.md`, at 3b47d28). Windows and WASM keep `wgpuQueueWriteBuffer`.
- **Unsafe API:** this needs Dawn's `BufferMapExtendedUsages`, an unsafe feature with no narrower alternative on Metal, so the macOS instance enables `allow_unsafe_apis`. No other unsafe API may be used. scx compiles only its own WGSL.
- **Threading and failures:**
  - The uploader belongs to the thread that submits, and only that thread pumps instance events. The slot flags are atomics.
  - A lost device or a failed map fails the frame at once.
  - When all 8 slots stay busy for 50 ms, that one frame uses `WriteBuffer` and is counted as `uploadBusyFallbacks`.
  - The most recently used slot is preferred, and slots idle for 120 frames are dropped.
- **Visibility:** the active path is reported as `upload_path` in the startup trace and `uploadPath` in perf.json. `bun run bench:mem-limit` fails on macOS unless it is `mapped`, and `SCX_MAPPED_UPLOAD=off` restores the old path.
- **Results:** on the Mac, scx is 83 to 100 MB above a bare Metal window (the D-53 limit is 150 MB), and stress-daw `work` is unchanged. On Windows the path is unchanged: `work` 0.61/0.92/1.05 ms and private working set 91 MB.
- **Reviewed by Fable.** Rejected:
  - a staging ring with `CopyBufferToBuffer`, which still blits, as wgpu's `StagingBelt` does;
  - the same path on D3D or WASM, where the feature is UMA-only or absent;
  - failing the frame when every slot is busy, because headless CI frames outrun the runner's GPU.
- **Follow-ups:**
  - one `FrameBinding` type that both upload strategies return, so `draw_run` has no branch;
  - measure whether requesting `CopySrc` only when capturing (Dawn then keeps `framebufferOnly`) lowers the footprint;
  - find out whether the 72 MB is a one-time pool, by varying the drawable size and by stopping the blits after N frames.

**D-55. The startup limit applies to the small apps; the stress scene's startup is reported only.** (2026-12-13)
- **Scope:** the Phase 0 limit "cold start to first frame under 150 ms with a V8 snapshot" is checked on `rune-hello-solid` and `hello-solid`, as the median of 20 warm launches. `stress-daw` (32,000 nodes) reports its startup with no limit. This is the user's choice. Rejected:
  - gating every app, including the stress scene;
  - also cutting the Mac window-creation cost now.
- **Results:**

  | App | Mac (M3 Pro, loaded machine) | Windows (RTX 5070 Ti) |
  | --- | --- | --- |
  | rune-hello-solid | 142.0 ms (passes) | 136 ms (passes) |
  | hello-solid | 144.2 ms (passes) | 137 ms (passes) |
  | stress-daw (reported) | 215.5 ms | 151.9 ms |

  The Mac passes have only about 5 ms of margin. On a busier Mac, a second round gave 154.7 and 155.8 ms.
- **Where the Mac time goes:** loading before `main` is about 32 ms, and Cocoa window creation 58 to 67 ms. Then about 33 ms pass between the scene being built and the first frame, a span no mark explains. In `stress-daw`, the window is created after the JS, and the first layout runs after the window, all on the main thread.
- **The 1 s Mac acquire stall:** it did not reproduce in 19 windowed runs on 1dc9ea6, under contention, overlap and screen capture. `perf.json` now has `acquireAll`, which gives the slowest acquire over all frames with its frame index, so the next occurrence can be placed.

**D-56. Phase 0 is closed; the V8 startup snapshot and code cache are removed.** (2026-12-13)
- **Phase 0:** closed on the spike report, `plans/spike-report.md` (7379cf3). Every exit criterion passes on Windows and the Mac under D-46, D-53 and D-55. V8 stays (D-44). The report's open items and risks carry into Phase 1.
- **Snapshot (decides what D-47 left open):** removed, with the code cache, the blob format and the snapshot tool. It saved 1 to 2.5 ms, inside the Mac's run-to-run noise of about 10 ms, and cost about 0.6 MB of memory, 0.56 MB of shipped size and a file format with its own failure list. The user's choice. Rejected: keeping it, and keeping it off by default.
- **Consequence:** the Phase 0 startup limit was written "with a V8 snapshot". Without one the small apps are expected at about 144 ms on the Mac and 136 ms on Windows; the thin Mac margin is a Phase 1 risk.
- **Measured after the removal (4432f1c), median of 20 warm launches:** Windows rune-hello-solid 138.1 ms, hello-solid 138.1 ms, stress-daw 148.6 ms. Mac (moderately loaded) 142.6 ms (p95 148.3), 144.6 ms (p95 153.6), stress-daw 210.6 ms. Both small apps still pass on the median; the Mac change is within noise.

**D-57. Phase 1 scope and definitions.** (2026-12-13)
- **Design:** `plans/phase-1-design.md`, written by Fable. Five milestones in order: M1 runner (`scx::run`) and headless flags; M2 paint primitives on one instance format; M3 clips, transforms and hit-test; M4 state, reconciler, events and scripted input; M5 performance, damage, sanitizers and the Phase 1 report. M1 starts after the snapshot removal (D-56) lands.
- **User's choices** (each was Fable's recommendation):
  - The hello knob jumps; `.motion()` is stored and ignored, and `--at` moves a virtual clock. Rejected: a minimal spring now; leaving `--at` out.
  - Damage tracking computes a damage rect per frame, reports it in the trace and `perf.json`, and skips the frame when it is empty. Frames are still drawn whole. Rejected: scissored partial redraw; moving it to Phase 4.
  - Real windows get pointer press and release on Win32 and Cocoa, through the same input records as scripts. Rejected: display-only windows until Phase 4.
  - Transforms are translate and scale; clips stay axis-aligned. Rejected: full 2D affine.
  - Cross-machine pixels: one golden set in the repository; no pixel may be further off than the cap `tools/ref/caps.json` has for the adapter that drew the picture, at most 2 levels (D-64, since 2026-12-28; before that 0.5% of the pixels could differ by more than 2 levels). Same-machine runs stay byte-identical. Rejected: per-adapter exact goldens; no stored goldens.
  - Sanitizers: macOS ASan, UBSan and a leak check, and Windows MSVC ASan without a leak check, on the C++-only executables. JS executables are excluded. Rejected: Mac only; everything including V8.
  - The thin Mac startup margin: add startup marks in M1, measure, and fix only our own code. Rejected: cutting Cocoa cost now; changing the limit.
  - Opacity multiplies into descendants, with no isolated groups. Rejected: offscreen group layers.
- **Accepted proposals:** the 2 ms paint limit is checked on `work` without JS, on a forced redraw of a release build, windowed, on both machines. Layout stays in `scx-tree` (D-35 overrides the plan's `scx-layout`). New criteria: nothing from Phase 0 regresses (stress-daw `work` p95 within 10% of D-50), and one script gives the same tree dump, ids included, on Windows and the Mac. `examples/hello` is `rune-hello` rebuilt on `scx::run`; `hello-window` and `hello-tree` go once the new suites cover them.

**D-58. Performance rules and the first performance work.** (2026-12-13)
- **Source:** `plans/research/cpp-performance.md` (a53c6dc). Every large win so far came from doing less work (text cache, culling, mapped upload, GPU-first startup); the remaining costs are startup and first layout, not frame `work`.
- **Work now (user's choice):**
  - First layout of stress-daw (about 47 ms): profile it, then remove the waste on one thread (a HarfBuzz buffer per shape call, repeated `FT_Set_Char_Size` and `hb_font_set_scale` at an unchanged size, the text string rebuilt per measure call, allocations per cached line).
  - Mac time before `main` (34.5 ms with V8 against 9.3 ms with JSC): profile with Instruments App Launch and `dyld_info`; fix only what is ours.
  - `-ffp-contract=off` on Apple clang, so floating point matches the Windows build for the cross-OS tree dump (D-57).
  - The rest folds into Phase 1: instance packing in M2, incremental layout write-back when Phase 3 needs it.
- **Threads:** text shaping may move to a worker pool later, only if the single-thread fixes are not enough, after FreeType and HarfBuzz thread safety is checked, and with its own decision (this extends D-23).
- **Rules (all nine accepted):**
  - A. A performance claim states before and after, p50/p95/p99 and max, N fresh-process runs, interleaved A and B, machine and flags, with the artifact in `artifacts/`.
  - B. No inline assembly. Intrinsics only in `engine/simd/`, each with a scalar reference and an E2E comparing both.
  - C. No fast-math: no `-ffast-math`, `-Ofast`, `/fp:fast` or `-ffp-contract=fast`.
  - D. GPU-facing and hot structs carry a `static_assert` on their size.
  - E. In hot-path files, `std::list`, `std::map`, `std::set`, `std::function` and `std::shared_ptr` need a `// PERF:` comment that says why.
  - F. Per-frame code reuses its buffers; `perf.json` reports allocations per frame and the steady-state E2E checks they do not grow.
  - G. No `[[likely]]`, `[[unlikely]]` or `__builtin_expect` without a `// PERF:` comment that points to a profile.
  - H. A new thread, atomic or lock outside the GPU worker needs a decision; no lock-free structure unless a profile shows the lock.
  - I. Microbenchmarks are scratch files: never committed and never the evidence for a decision.
  B, C, D, E, G and H are enforced by `bun run lint` where a rule can check them.
- **Results:**
  - Mac time before `main` was dyld handling the 47,477 symbols the V8 executables exported, not static initializers, dylibs or page faults. Every macOS executable now exports only `_main` (`cmake/macos-exports.txt`). Mac, 20 warm launches per cell, two interleaved rounds, V8, loaded machine: `pre_main` 31 to 5 ms p50; rune-hello-solid 140 to 145 down to about 118 ms p50 (p95 131 to 142); hello-solid 142 to 153 down to 113 to 119 ms (p95 128 to 137); stress-daw about 230 down to 189 ms. The Mac startup margin under 150 ms grows from about 5 ms to about 30 ms. JSC was not re-measured.
  - First layout of stress-daw (Windows, win-release, 40 interleaved fresh runs per side): 47.6 to 45.3 ms p50 (p95 49.3 to 47.9). Startup total unchanged (152.7 against 152.5 ms p50), because the layout runs during the GPU wait. What remains is about 15 ms of Yoga itself, about 10 ms of `hb_shape`, and about 10 ms of style sync into Yoga (single-run timers, rough).
  - `-ffp-contract=off` changed no tree or pixel on the Mac scenes compared (rune-hello, hello-tree).
  - Allocations per frame on the frame thread (stress-daw, win-debug, 600 frames): live meters 97 p50 and max; signals 239 p50, 441 max. Flat across the run.
- **Mac startup marks (M1, b506770, loaded Mac, scx-hello, 20 runs, medians):** pre-main 9.0 ms; GPU adapter by 23 ms; Cocoa window creation about 71 ms (to 99 ms); then about 39.6 ms from entering the frame loop to the platform's first frame callback; our own frame (layout to present) about 2.3 ms; window show about 6 ms. The Solid apps show the same 39.6 to 40.1 ms wait. Tree dumps of `scx-hello` are byte-identical on Windows and the Mac (both scenes, both scales), and ten Metal snapshots share one hash.
- **First frame before the first event poll (1cf790c):** the ~40 ms Mac wait was our run loop calling `poll_events()` before the first frame; the first `nextEventMatchingMask` takes 31 to 42 ms while AppKit starts event delivery and returns nothing. The loop now draws the first invalidated frame before the first poll, while the window is still hidden. Mac, 20 fresh launches, two interleaved rounds, load under 6: scx-hello 108 to 110 down to 76 to 78 ms; rune-hello-solid 114 to 117 down to about 82 ms; hello-solid 116 to 124 down to 82 to 84 ms. Windows (same method) is unchanged within noise: 139 to 142 ms before and after.
- **Phase 1 M2 on the Mac (67508c4, M3 Pro):** all 16 paint-lab goldens made on Windows pass on Metal with 0 pixels over the D-57 threshold (max channel difference 2); ten snapshots per scene share one hash; the mapped upload draws byte-identical pictures to `SCX_MAPPED_UPLOAD=off`; `bench:mem-limit` passes at 87.7 MB above bare Metal. stress-daw `work` is within 4% of master. Two findings: requesting `CopySrc` only when capturing saves no memory on Metal (within 1 MB, D-54 follow-up closed), and M2 sits about 6 to 7 MB above master over a bare Metal window (cause not found; well under the 150 MB limit).
- **Phase 1 M3 (2fb3247):** clips with rounded corners, translate and scale transforms, clip-aware culling, `hit_test` and `--hit`. Windows: e2e 472 pass, 0 fail; stress-daw `work` p95 +4.4 to 4.7% against M2. Mac: the four new goldens have 0 pixels over the D-57 threshold, snapshots repeat, both upload paths match, the hit table passes, memory 88.6 MB above bare Metal. Paint p95 on the stress scene rose 35 to 40% on the Mac (0.47 to 0.66 ms; `work` p95 signals about +10%) with unchanged visit counts; a follow-up caches per-node transform and clip flags.
- **Phase 1 M4 (4f1cd53, 4fd3b10):** `Cx<State>`, `on_press`, the reconciler, one event path through the event buffer, a virtual clock, `--script`, `--trace`, `--at`, and pointer press and release in real windows. Windows: e2e 516 pass, 0 fail; a posted click flips the hello switch and draws one frame; stress-daw `work` p95 +0.3% / -0.6%. Mac: real CGEvent clicks at 2x flip the switch and map y correctly, press-and-release-off does nothing; the scripted tap's tree hash equals the Windows hash on mac-debug, mac-release and mac-debug-jsc (D-57 cross-OS criterion met for hello). A Mac paint re-measure of the d9c8b91 fix was inconclusive (load 4 to 44); under that load M2, M3 and M4 paint p95 were within noise of each other.

**D-59. Run batching is adaptive, damage is incremental, and an unchanged batch is reused.** (2026-12-14)
- **Design:** `plans/phase-1-m5-incremental-damage.md`; commits 0486877 (plan), f198734, d8b571f, 8c50794, 2cd095c, ca4a75c and the step 6 commit on `ci/phase1-m5`.
- **Adaptive batching (5eb5d5b):** paint runs the batcher only when a frame has at least 256 draw runs and an average run of at most 4 instances (`kBatchMinRuns`, `kBatchMaxRunLength` in `batch.h`). `SCX_BATCH=on|off` forces it for measurement. On Windows it took the 5,000-node scene from 4.64 to 1.56 ms. On the Mac (re-measured on 0bac3df) stress-daw paint p95 was about 0.54 ms for M2, 1.64 ms with `SCX_BATCH=on` and 0.55 ms with the automatic rule; automatic `work` p95 was +4.9% (signals) and -2.9% (live) against M2. (An earlier note here said "0.065 to 0.215 ms"; that figure was wrong.) Rejected: always on; always off; a grid cell of 8 to 128 px (no gain).
- **Incremental damage:** the tree marks each slot a mutation can change the drawing of (`PaintMark::kSelf` or `kSubtree`; layout marks every node whose rect changed; a rollback, the start and more than 1,024 marks say "compare everything"). Paint records where each node's subtree landed in the tree-order scene (`NodeSpan`) and `paint_inherits` says which props a parent passes down. Damage compares only the marked ranges, old against new. The full compare stays as the fallback and as the oracle. Damage is always computed on the tree-order scene. Rejected: a faster byte compare (no gain), hashing instances, a version counter on live slots (D-58 H).
- **Checking mode:** `SCX_DAMAGE_CHECK=1` and `scx-ops-replay --damage-check` verify, every frame, that nothing outside the marks changed, that incremental and full agree on "nothing changed", that every added or removed instance is inside the rect, and that a reused or patched batch equals a fresh one. A violation fails the run. Every C++ E2E suite runs with it on; timed and allocation runs run with it off (it allocates), and a separate 50-frame run per bench mode has it on.
- **Batch reuse:** the batched scene is kept. It is drawn again when no instance differs, patched in place (`RunBatcher::patch`, each item knows its scene slot) when the changed instances keep their count and kind and stay inside the bounds their layers were chosen with, and rebuilt otherwise. Rejected: a partial rebatch when bounds grow.
- **Q1 A:** a forced frame (`--bench`, `--frames`) always paints, so the 2 ms gate keeps measuring the paint walk. **Q2 A:** the 2 ms `work` p95 gate (D-57 P2) stays on the static scene and also applies to `--bench-touch 64`, on both machines; `--bench-move 64` and `--bench-cold` are reported only. **Q3:** N is 64, plus one reported run that touches every drawing node (4,321 of them). Step 7 (skip paint for an unmarked frame) is not built.
- **New flags:** `--bench-touch N`, `--bench-move N`, `--bench-cold` (one at a time, with `--bench`). `perf.json` gains `ms.apply`, `damage.mode` (incremental, full and whole shares), `damage.marked`, `damage.comparedItems`, `damage.check`, `paint.batch` (reused, patched, rebuilt shares) and `edit`.
- **Results, Windows (RTX 5070 Ti, D3D11, release, windowed, 5 rounds, medians of per-run percentiles, ms):** interleaved A/B on the static 5,000-node scene (the machine's speed drifts between sessions, so only a pair run together is comparable):

  | A/B | work p50 | work p95 | damage p50 | batchMs p50 | allocs/frame |
  | --- | --- | --- | --- | --- | --- |
  | step 0 baseline (0bac3df) | 1.234 | 1.716 | 0.075 | 0.564 | 47 |
  | step 1 vs base | 1.475 vs 1.480 | 2.125 vs 2.110 | 0.074 vs 0.084 | | 39 vs 47 |
  | step 2 vs 1 (marks written) | 1.419 vs 1.416 | 2.129 vs 2.043 | | | 39 |
  | step 3 vs 2 (incremental compare) | 1.217 vs 1.292 | 1.671 vs 2.110 | 0.0005 vs 0.0768 | | 39 |
  | step 4 vs 3 (batch reuse) | 0.760 vs 1.380 | 1.099 vs 1.766 | 0.0010 vs 0.0012 | 0.0000 vs 0.566 | 39 |

  Step 5 modes on the final build (`artifacts/bench/m5-incremental-damage/step5/`):

  | mode | work p50 | p95 | p99 | max | damage p95 | batchMs p50 | allocs |
  | --- | --- | --- | --- | --- | --- | --- | --- |
  | static (gated, 2 ms) | 0.680 | 1.066 | 1.319 | 2.069 | 0.0011 | 0.0000 | 39 |
  | touch 64 (gated, 2 ms) | 0.755 | 1.119 | 1.469 | 2.200 | 0.0146 | 0.0014 | 231 |
  | move 64 (reported) | 1.472 | 1.933 | 2.221 | 3.093 | 0.0415 | 0.597 | 231 |
  | cold (reported) | 1.415 | 1.849 | 2.119 | 2.832 | 0.0005 | 0.613 | 39 |
  | touch every drawing node (reported) | 2.267 | 3.035 | 3.580 | 5.079 | 0.113 | 0.532 | 7,635 |

  Touch 64 compares 128 instances and patches the batch every frame; move 64 and cold rebuild it every frame. The tail of static (max 2.07 ms) is a single frame in one run; p99 is 1.32 ms.
- **Unexplained:** `record` and `submit` p95 rose a little at step 4 (0.058 to 0.081 and 0.180 to 0.252 ms) while `batchMs` fell to 0; a different draw-call layout or noise, not found.
- **Warm clock (benchmark only):** on a quiet Mac the cores stay at a low clock through the short per-frame burst (static `work` p95 about 2.8 ms, touch 64 about 3.1 ms; 0.3 to 1.3 ms with another core busy). `--bench` therefore starts one helper thread (`scx::WarmClock`, `engine/core/include/scx/core/warm_clock.h`: default priority, spins on a relaxed stop flag with `std::this_thread::yield()`, joined in the destructor) that keeps another core busy, and the D-57 P2 2 ms gate is measured at full clock. `--bench-clock warm|quiet` (default `warm`) on `scx-bench-static`, every `scx::run` app and `scx-stress-daw`; `perf.json` has `"clock"`; quiet numbers are reported with no limit. This is the measurement and decision that D-58 rule H asks for, and the header is on the concurrency allow-list for it. Shipped apps never start the helper. Rejected: `QOS_CLASS_USER_INTERACTIVE` and `THREAD_TIME_CONSTRAINT_POLICY` (measured, no effect), `os_workgroup` intervals (audio threads only), and a separate, looser Mac limit. Reusing an unchanged subtree's paint is deferred. Windows (RTX 5070 Ti, release, `SCX_DAMAGE_CHECK=0`, 3 interleaved rounds, medians of per-run `work` ms, p50 / p95 / p99): static warm 0.567 / 0.766 / 0.922, quiet 0.508 / 0.876 / 1.208; touch 64 warm 0.625 / 0.829 / 1.075, quiet 0.564 / 0.930 / 1.160. The helper raises p50 by about 0.06 ms and lowers p95 and p99, so it does not hurt Windows.
- **Results, Mac (M3 Pro, Metal, mac-release at 594ee65, windowed, `SCX_DAMAGE_CHECK=0`, 5 interleaved rounds of fresh processes, 6,512 nodes, medians of per-run percentiles, ms; 2026-12-16):** every round started with 1-minute load under 3 (2.73 to 2.93; another thread's simulator tests kept the 15-minute load at 3.5 to 7, so the wait for a quiet machine took about 20 minutes). A first set of five rounds that ran at load 3.3 to 8.2 gave the same picture (static warm p95 0.364, touch 64 warm 0.461; quiet 2.0 and 2.3). The gate passes: static warm work p95 **0.332** and touch 64 warm **0.445**, against 2 ms. Per-round work p95, static warm: 0.340, 0.332, 0.343, 0.275, 0.272; touch 64 warm: 0.522, 0.490, 0.445, 0.314, 0.374 (quiet: static 1.95 to 2.24, touch 64 2.31 to 2.51).

  | mode | clock | work p50 | p95 | p99 | max | paint p95 | damage p95 | batchMs p50 | allocs |
  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
  | static (gated) | warm | 0.257 | 0.332 | 0.357 | 0.440 | 0.232 | 0.0010 | 0.0000 | 40 |
  | static | quiet | 1.079 | 2.101 | 2.589 | 2.970 | 1.693 | 0.0030 | 0.0000 | 40 |
  | touch 64 (gated) | warm | 0.325 | 0.445 | 0.484 | 0.605 | 0.293 | 0.0210 | 0.0010 | 232 |
  | touch 64 | quiet | 1.645 | 2.466 | 2.973 | 3.335 | 1.906 | 0.0890 | 0.0090 | 232 |
  | move 64 | warm | 0.657 | 0.778 | 0.863 | 0.941 | 0.667 | 0.0210 | 0.366 | 232 |
  | move 64 | quiet | 1.679 | 3.078 | 3.345 | 3.789 | 2.607 | 0.0940 | 0.876 | 232 |
  | cold | warm | 0.625 | 0.734 | 0.792 | 0.853 | 0.653 | 0.0000 | 0.371 | 40 |
  | cold | quiet | 1.012 | 2.628 | 3.080 | 4.270 | 2.322 | 0.0010 | 0.553 | 40 |
  | touch every drawing node | warm | 1.169 | 1.316 | 1.387 | 1.626 | 0.762 | 0.0840 | 0.377 | 7,636 |
  | touch every drawing node | quiet | 2.659 | 3.244 | 3.856 | 4.911 | 1.985 | 0.2110 | 0.803 | 7,636 |

  Static paint p95 is 0.232 ms warm and 1.693 ms quiet, against 3.2 to 3.4 ms before D-59 (the earlier figure was a quiet-clock run). `perf.json` `clock` matched the flag in all 100 runs. During a warm run `ps -M` shows 9 threads, one at 99.6% CPU (the helper); a quiet run shows 8 threads and none busy; the process is gone after exit with code 0. An idle `scx-hello` window (no `--bench`) used 0.01 s of CPU over 10 s (about 0.1%).
- **Mac, stress-daw (32,191 nodes, 3 runs each, medians, work p50 / p95 / p99 and paint p95, ms):** signals warm 0.228 / 0.371 / 0.425, paint 0.097; signals quiet 0.559 / 1.047 / 1.240, paint 0.390; live warm 0.186 / 0.258 / 0.295, paint 0.096; live quiet 0.624 / 0.960 / 1.165, paint 0.419. The Mac M2 numbers were 1.75 (signals) and 1.38 ms (live) work p95, with the clock state unknown; both clocks are now well under them (about 79% and 40% lower warm and quiet for signals, 81% and 30% for live), so the 10% bound holds. Memory (`bun run bench:mem-limit`): bare Metal window 194.0 MB, stress-daw live 285.0 MB, difference 91.0 MB against the 150 MB limit.
- **Mac checks (594ee65):** `SCX_PRESET=mac-release bun test tools/e2e/bench.test.ts` 8 pass; `bun run lint` exit 0 (wasm clang-tidy skipped, no wasm compile database); `bun run typecheck` and `bun run test:lint-rules` (26 pass) exit 0; `bun run test:e2e` on mac-debug 523 pass, 54 skip (WebAssembly cases), 0 fail; `bun run test:asan` 245 pass, 3 skip, 0 fail, 0 leaks; `bun run bench:mem-limit` PASS.

**D-60. Phase 1 is closed.** (2026-12-16)
- **Report:** `plans/phase-1-report.md` (1632a5f). Every exit criterion of the plan and D-57 is met on Windows and the Mac: snapshots byte-identical on one machine and within the D-57 tolerance across machines; the tree dump stable and schema-checked; the scripted tap flips the switch and moves the knob 16 points; the 5,000-node scene and `--bench-touch 64` under 2 ms `work` p95 at full clock (D-59); no leaks under the sanitizers; nothing from Phase 0 regresses; one script gives the same tree dump on both OSes; `hello` is `rune-hello` on `scx::run`.
- **Carried forward:** reusing an unchanged subtree's paint (deferred, D-59); the small rise of `record` and `submit` p95 with batch reuse; M2's extra 6 to 7 MB on Metal; Win32 resize and capture loss and Cocoa at 1x untested; PresentMon after a reboot; and the later-phase items the plan lists (CPU first frame D-41, the V8 watchdog, other browsers and WebGL2, Intel integrated GPUs).
- **Next:** Phase 2 of `plans/native-engine-plan.md` (JS bridge, Solid packages, WASM), designed by Fable before any implementation.

**D-61. Phase 2 scope and definitions.** (2026-12-16)
- **Design:** `plans/phase-2-design.md`, written by Fable. Seven milestones in order: M1 decoder fuzz and limits; M2 JS apps on `scx::run` (`JsAppSpec`), timers, `performance.now` and JS limits; M3 events to JS and reads; M4 `@scx/tokens`, `@scx/primitives` and the Solid `hello`; M5 WASM parity; M6 `scx dev`; M7 the performance check and the Phase 2 report.
- **Proposals P1 to P14 accepted as written**, among them: no V8 snapshot of the app (D-56 stands); `hello.tsx` is the Solid twin of `examples/hello`, built from the primitives; V8 and WASM tree dumps are compared with ids; "Phase 0 numbers still hold" is an interleaved A/B against a build of 89341b1; JavaScriptCore gets every runtime feature and gates nothing; Helium is the only browser; `engine/js-app` folds into `engine/scx`.
- **Fast API (Q1 A):** built for `measure` and `hitTest` in M3 behind `Runtime::make_fast_function`, kept only if it is at least 2x cheaper per call on both machines; otherwise removed and the numbers recorded.
- **Watchdog (Q2 A, the decision D-58 rule H asks for):** one thread in `scx-js-v8`, started only with `--dev` and in E2E runs, that ends a JS entry running longer than 5 s with `TerminateExecution`. Shipped apps start no thread.
- **Reload on save (Q3, as Rune does it):** a full reload into the same window and GPU device (new JS runtime and document), and a handoff hook that carries engine-side state across the reload by node path. Phase 2 has nothing to hand over; scroll offsets and running animations use the hook from Phase 4, as Rune's `hot_state` does. A reload that fails keeps the previous app running (Rune's transactional `HotViewSlot`). JS app state is lost. Rejected: state-preserving hot module replacement; restarting the process on save.
- **Style names (Q4, Rune's vocabulary as the C++ builder already adapts it):** TypeScript styles use the C++ builder's names, which follow Rune's builder (`size`, `radius`, `fill`, `absolute`, `center`, `gap`, `font` and the rest), next to the schema's prop names. One table in `schema/` defines each shorthand and what it expands to; it generates the C++ builder method and the TypeScript expansion, so the two cannot drift. Expansion happens where the style is written (in the C++ builder, and in JS when `@scx/solid` writes props), as Rune expands at construction; the decoder sees only schema props. Tokens are style fragments (`font: type.title`).
- **A refused batch (Q5, as Rune does it):** values are checked where the app sets them, as Rune's typed builder does: the generated TS types refuse wrong kinds, and `props.ts` checks kind and range from the schema and throws at the app's own line, so a batch stays valid. An engine refusal is then a bug in our writer: it is reported, the last good tree stays on screen, the app is marked broken, and `scx dev` reloads on the next save. No resync path.
- **M1 results (decoder fuzz and limits), Windows:** the decoder had no limit on pending chunk words (`Document::flush_chunk` only framed the chunk, so a writer that flushes and never commits grew memory without bound); now `maxPendingChunkWords` = 4,194,304 words (ops plus string bytes as words, 16 MiB; it must hold the largest legal batch, 262,144 nodes, which the reconcile-lab ids case sends) is a schema limit, a chunk past it is refused with the new reason `pending_chunk_limit` (failure 32), and the next apply drops the batch and every pending chunk. `scx-ops-fuzz` (`engine/headless`, native and WebAssembly) reached all 30 reasons and all 17 opcodes; applied share 41.6% over 1,000,000 batches (seed 1); 1,000,000 batches on win-release took 32.5 s (final hash `981d9deb3af2f979`), so CI runs 100,000 per push (about 3 s in WebAssembly and 26 s on the win-debug build) and the million is a local step (`SCX_FUZZ_BATCHES=1000000`). Seed 1, 100,000 batches gives final tree hash `eed23b2af61374ee` on Windows native and on WebAssembly under Bun (stored in `tools/e2e/fixtures/fuzz/final-hashes.json`). Under `bun run test:asan` (win-asan) the 100,000-batch seed 1 run gives the same hash in about 50 s with no report. Mac (M3 Pro, mac-release, seed 1): 100,000 batches in 2.7 s and 1,000,000 in 27.0 s, both with exactly the Windows final and layout hashes (`eed23b2af61374ee`/`401fc385a2f5d85a`, `981d9deb3af2f979`/`e3a361be31fad07d`), all reasons and opcodes reached, peak pending words 4,191,855; the 100,000-batch run passes under macOS ASan and UBSan in CI. UBSan on macOS found a float-to-int overflow inside Yoga (a finite margin of -1.757e21); layout now holds lengths to plus or minus 1e9 (NaN still means undefined), and the fuzz hashes did not change. M1's exit (1,000,000 batches on both machines with equal final hashes) is met.
- **M2 results (JS apps on `scx::run`, timers, `performance.now`, JS limits), Windows:** `scx::run(JsAppSpec)` runs a Solid bundle on the runner's flags, frame loop and headless path; `engine/js-app` is folded into `engine/scx`, `scx-app --bundle app.js` hosts any bundle, and rune-hello-solid and hello-solid are one `main` each (stress-daw keeps its own `main` for its stall, rescale and `perf.json` options and builds on `scx::JsApp`). `scx-runtime` has the timers and `performance.now` on `scx::Clock` (virtual in headless: `--at` and script `wait` run the due JS timers; real in a window: the earliest due time is the loop's deadline), with the HTML ordering rules. A frame with nothing due enters JS zero times (stress-daw live idle: 0 entries per frame; idle hello window: 15.6 ms CPU, one timer tick, over 10 s). Startup A/B against 3b2945b, 20 warm launches, two interleaved rounds, median / p95 of total to first frame (limit 150 ms): rune-hello-solid 140.7 / 149.6 before and 137.9 / 142.2 after (round 1), 136.4 / 138.7 and 136.8 / 138.9 (round 2); hello-solid 137.3 / 139.6 and 137.1 / 140.6, 136.1 / 141.1 and 137.5 / 140.5. Exit 133: on Windows `new ArrayBuffer(2**45)` was already a catchable `RangeError` on the baseline, so the 133 (SIGTRAP) could not be reproduced here; the V8 allocator is now wrapped in a cap (one allocation and total live bytes, `--max-heap-mb` else 2048 MB), so it is a `RangeError` on every OS. On the Mac the base build (3b2945b, mac-release V8) aborted with `Check failed: change_in_bytes < kMaxReasonableBytes` and exit 133; with the cap it prints one step line with `RangeError: Array buffer allocation failed` and exits 0, on mac-debug, mac-release and JavaScriptCore. The watchdog (Q2) is on with `--dev`, with `SCX_WATCHDOG_MS` and by default in `scx-js-run`; the E2E case `[infinite-loop]` ends in one report and the app keeps its tree. JavaScriptCore has no watchdog. Artifacts: `artifacts/bench/phase-2/m2/startup.md`, `artifacts/e2e/timers/`. Mac (bb63405, M3 Pro): e2e on mac-debug 560 pass, 55 skip, 0 fail; `test:asan` 258 pass, 0 fail, 0 leaks; the JS suites on JavaScriptCore 97 pass, 1 fail (`[watchdog-keeps-tree]`, which assumes the V8 watchdog; it is now skipped on JSC builds); startup A/B against 3b2945b on mac-release, 20 warm launches, two rounds, load under 3: rune-hello-solid 75.4 / 77.1 ms median before and 76.0 / 75.0 after, hello-solid 76.8 / 75.8 and 77.9 / 76.4, worst p95 87.0 ms; an idle windowed hello used no CPU over 10 s with and without `--dev` (12 threads with `--dev`, 11 without: the watchdog). Known limit: the 2,048 MB default cap on live ArrayBuffer bytes also applies to shipped apps; `--max-heap-mb` raises it.
- **M3 results (events to JS, `measure`/`hitTest` reads, Fast API A/B), Windows:** input is hit-tested in C++, written to the event buffer and delivered to JS in one `dispatch` call per frame (`onPress` writes `LISTEN`); `hitTest(x, y)` is on both hosts, and reads see pending writes. `props.ts` checks kind and range and throws at the app's call site; an engine refusal is reported once, the last good tree stays, the app is marked broken and nothing is resynced (Q5). **Fast API (Q1): removed.** The V8 16.0.141.13 variant (`CFunction` with `FastApiCallbackOptions`, which has no `fallback`, so a fast call cannot decline and had to sync, lay out and answer by itself) worked (all answers equal to the plain path over 300,000 mixed write/read calls) but was not 2x cheaper. win-release, 7 rounds of interleaved fresh `scx-app` processes, 100,000 calls per read (warm: 20 x 100,000), median ns per call plain / fast: `measure` 140 / 100 first pass (1.40x), 138 / 85 warm (1.62x); `hitTest` 190 / 110 first (1.73x), 180.5 / 105.5 warm (1.71x). The rule needs 2x on both machines and Windows alone misses it, so the variant, `make_fast_function`, `SCX_FAST_API` and the bench were removed; the numbers stay here. The cost of a read is mostly the apply and layout check, not the call. The fast variant was not measured on the Mac: Windows alone decides the rule. Mac (0127f4f, M3 Pro): e2e on mac-debug 576 pass, 57 skip, 0 fail; the JS suites on JavaScriptCore 100 pass, 2 skip, 0 fail; `test:asan` 258 pass, 0 fail, 0 leaks; a real CGEvent click at 2x on an 800x600 window hit the pad and flipped state through `onPress` (the real-click E2E case is Windows-only, so this was done by hand); startup A/B against 6212ea1 on mac-release, 20 warm launches, two rounds, load about 3: hello-solid 79.2 / 75.1 ms median against 76.3 / 77.7, rune-hello-solid 78.1 / 75.6 against 76.0 / 74.7, worst p95 87 ms. GitHub's macos-latest job could not get a runner for this branch (three tries), so the Mac evidence is this local run.
- **M4 results (`@scx/tokens`, `@scx/primitives`, shorthands, the Solid hello), Windows:** `schema/tokens.json` (Rune's dark and light colors hello uses, the accent, the type scale as `{size, weight, lineHeight}` fragments) generates `scx::tok` and `@scx/tokens`; `schema/shorthands.json` (18 shorthands: `size`, `w_full`, `h_full`, `radii`, `border`, `gradient`, `shadow`, `translate`, `scale_xy`, `origin`, `grow`, `align`, `justify`, `direction`, `center`, `absolute`, `color`, `font`) generates the C++ builder methods (`shorthands.inc`), the TS table that `@scx/solid` expands where it writes a style (`schema/generated/shorthands.ts`) and `Style` (`packages/solid/src/style.ts`, ranges in the doc comments). `examples/hello/app.tsx` (`scx-hello-solid`, from `View`, `Text`, `Pressable` and the tokens, no `scxApp`) replaces `examples/rune-hello-solid`; the old `examples/hello-solid` is `examples/cards`' Solid twin (`scx-cards-solid`). The Solid hello's trees equal the C++ hello's with ids stripped and its PNGs are byte-equal at 1x and 2x on the hardware adapter and on WARP, both scenes; Phase 1's `tap.json`, unchanged, flips it through `onPress`, writing `set_f32`, `set_color`, `set_text` and a commit (3 ops) against the C++ reconciler's `set_style_block` x2, `set_text` and a commit (3 ops). The JS driver's `--trace` now has `batch` lines with op counts (a C++ change; the count needs it). **babel-preset-solid:** npm `latest` is 1.9.19 (Solid 1), `next` is 2.0.0-rc.2 (published 2026-11-10) and there is no 2.0 release, so the pin stays at 2.0.0-rc.2. Bugs found by the new tests and fixed: a shorthand flag that is `false` wrote its props (`center: false` set centering). win-debug e2e 668 pass, 4 skip, 0 fail; `test:asan` 287 pass, 1 skip, 0 fail; `lint` exit 0 (oxlint, anti-slop-cpp, clang-format, build-flags, clang-tidy, clang-tidy wasm); `test:lint-rules` 26 pass. Runtime script 96,751 to 102,871 bytes (+6,120: the expansion code and the table); the hello app bundle is 2,592 bytes (primitives and tokens included; they are not in the runtime script, so an app that does not import them pays nothing). Startup A/B against 9a9713c on win-release (RTX 5070 Ti, D3D11), 20 warm launches, two interleaved rounds, median total to first frame, base / new: hello-solid 139.8, 140.1 / 139.3, 138.9 ms; cards 140.8, 138.3 / 138.6, 138.9 ms; worst p95 143.5 ms, under 150. Mac (429f9b5, M3 Pro): e2e on mac-debug 613 pass, 57 skip, 0 fail; the JS suites on JavaScriptCore 187 pass, 2 skip, 0 fail; `test:asan` 258 pass, 0 fail, 0 leaks; the Solid hello equals the C++ hello on Metal (tree with ids stripped, pictures, both scenes, 1x and 2x, V8 and JavaScriptCore) and `tap.json` flips it on both engines; startup A/B against 9a9713c on mac-release, 20 warm launches, two rounds, load under 3, median / p95 base and new: hello Solid 74.6 / 80.3 and 75.8 / 86.0, 73.7 / 79.1 and 75.1 / 80.5; cards Solid 78.6 / 85.2 and 78.6 / 85.2, 76.6 / 86.0 and 78.0 / 81.2 ms. GitHub's macos-latest job did not run on this branch (a runner network error, then no runner), so the Mac evidence is this local run.
- **M5 results (WebAssembly parity), Windows:** one script interpreter, `scx::script::ScriptMachine` (library `scx-script`, native and WebAssembly): a `ScriptHost` does the input, wait, idle, snap and tree actions; `next()` returns `kPending` for a step the host cannot finish in the call (a browser `wait` runs JS timers, a `snap` waits for the GPU read-back) and the host `resume`s it. The native headless runner loops it (`DriverHost`); the WASM page answers each pending kind in TS (`script-player.ts`). Deviation: the native windowed runner has no `--script` (failure 21), so it shares nothing; it takes real clicks. The WASM exports `_scx_pointer`, `_scx_events_ptr`, `_scx_script_load`, `_scx_script_next` (and `_resume` and the readers) are in; the page forwards canvas pointer events from `getBoundingClientRect`; `?clock=virtual` is a TS clock with timers.cc's rules, so `wait` equals native `--at`. **Criterion 1 (Helium 159.0.8154.58, RTX 5070 Ti):** hello bundle tree dumps with ids equal native V8 at the first frame, after one tap and after two; render-target PNGs: 0 of 64,000 pixels (1x) and 0 of 256,000 (2x) differ at all, worst channel 0 (D-57's limit is a channel off by more than 2 levels, at most 0.5%); `tap.json` unchanged gives the same; real CDP clicks flip the switch at dpr 1, 1.25 and 2, with the canvas at the origin and offset and scrolled; the `SCX_WASM_GPU=0` path runs in Bun and in headless Chrome `?gpu=0` (12 pass); full `wasm.test.ts` 60 pass, 0 fail. **Criterion 2 (P5, brotli quality 11):** hello page 729,011 bytes (scx.wasm 670,543, scx.js 23,508, runtime.js 26,521, app 925, page script 7,323; the tool's total of the page's files; the `[payload]` test counts gzip 929,616 and raw 2,478,497; fonts on their own line, brotli 160,952); stress-daw page 730,077 (gzip 930,809, raw 2,482,152; fonts 318,469): about 0.73 MB against 3 MB. **Size flags, each tried alone on the same base (hello total brotli, base 728,820):** `-Oz` 714,152 (-2.0%), `-flto` 730,510 (+0.2%), `--closure=1` 718,171 (-1.5%); all three together 699,801 (-4.0%). None reached 5%, so none was kept and no flag commit exists. `bun run web:measure`, stress-daw, 3 interleaved rounds against a build of master 34c90f2 (`artifacts/bench/phase-2/m5/web-measure.md`): work p95 signals 0.5, 0.6, 0.6 ms (master) against 0.6, 0.6, 0.6 (M5); live 0.4, 0.4, 0.4 against 0.5, 0.5, 0.5; frame p95 8.3 to 8.4 ms for both (133.3 Hz); the timer quantum is 0.1 ms, so the live difference is one quantum, and every run passes the 8.3 ms criterion. win-debug e2e 681 pass, 0 fail; `test:asan` 287 pass, 0 fail; `lint` exit 0. Mac (M3 Pro, Helium 159.0.8154.58, Metal): hello tree dumps with ids equal native V8 at the three points, 0 of 64,000 pixels differ at 1x and 0 of 256,000 at 2x (worst channel 0); paint-lab equal at 1x and 2x; stress-daw frame 0 0 of 1,296,000 for both variants; real CDP clicks flip the switch at dpr 1, 1.25 and 2, plain and offset and scrolled; payload hello 728,793 brotli, stress-daw 729,859; `lint` exit 0; mac-debug e2e 673 pass, 10 skip, 0 fail; the JS suites on JavaScriptCore 141 pass, 2 skip, 0 fail; `test:asan` 258 pass, 0 fail, 0 leaks. Two macOS-only faults were fixed before the merge: the browser finder now knows macOS Helium, and the Bun script run imports from the real path of its temporary directory, since Bun failed to resolve a copied bundle through the /var to /private/var symlink. GitHub CI passed all five jobs, macOS included.
- **M6 results (`scx dev`, `scx bundle`), Windows:** reload on save is built as D-61 says (full reload into the same window and GPU device, handoff hook called and tested with nothing to hand over, a failed reload keeps the previous app); the watcher learns a bundle's inputs from Bun.build's metafile (open point settled). All 22 rows of the failure list in `tools/e2e/dev.test.ts` pass on win-debug (V8). Reload time, save to presented frame, median of 20: 248 ms win-debug (min 153, max 261), 140 ms win-release (min 127, max 166); bundle written to presented frame 188 ms and 83 ms, host load 13.4 ms and 7.0 ms (the rest is the CLI's rebuild and the host's 100 ms poll). 50 reloads, private working set: win-debug 31.38 MB at reload 5, 31.19 MB at reload 50 (delta -0.2 MB); win-release 31.61 MB and 31.83 MB (delta +0.2 MB), limit 5 MB. The trace has one adapter line and one startup report for 20 reloads. Idle CPU over 10 s (12 s run minus 2 s run): without `--dev` 0.3% (win-debug) and 0.3% (win-release), with `--dev` 0.8% and 0.3%, all under the 2% bound of D-40's check (a 100 ms wake costs next to nothing). The 50-reload row found a real bug: `RetainedPaint` kept a pointer to the old document and wrote its paint marks after the reload had freed it (a heap write after free that crashed the host about one run in four); `FrameRenderer::set_document` now detaches it. Mac (M3 Pro, Metal, 1-min load under 3): the 46 rows of `dev.test.ts` over V8, JavaScriptCore and release give 45 pass, 1 skip (`[watchdog-recovers]` on JavaScriptCore, which has no watchdog), 0 fail; reload, save to presented frame, median of 20: 622 ms mac-debug (min 519, max 633), 146 ms mac-release (128 to 246), 630 ms mac-debug-jsc, 246 ms mac-release-jsc; host load 9.8 ms and 4.0 ms; idle CPU with `--dev` 0.06% (mac-debug) and 0.16% (mac-release), about 0 without; `[web-reload]` passes in Helium; a real `scx dev` session reloaded an edited label in 186 ms with one adapter and one startup line, and Ctrl+C ended the CLI and the host within 16 ms. The Mac memory row measures the physical footprint without graphics-owned memory (`vmmap --summary` at reloads 5 and 50: the dirty and swapped size of every region except those named `(graphics)`, `IOAccelerator` or `IOSurface`), because the raw footprint flips by about 7.3 MB at random reloads with no leak: the `owned unmapped (graphics)` region (186 MB) changes how its dirty pages are counted, `leaks` reports 0 leaks after 150 reloads, and malloc stays flat. With that measure, 5 runs over the four Mac presets (20 results) give deltas between -1.83 and +1.39 MB, all under 5 MB. Two test bugs were fixed before the merge: `[one-device]` read the trace before the last `reload_presented` line was written, and `[watchdog-keeps-tree]` (from M2) skipped on `SCX_PRESET` while it runs the default backend, JavaScriptCore under `SCX_BACKENDS=jsc`. `[timer-wakes-loop]` and `[idle-no-js]` in `timers.test.ts` failed three times on GitHub's macOS runner during M6 (163 ms against 150, 2.09% against 2%) and passed on every local Mac run; the cause is not found.

**D-62. Testing moves to tear.** (2026-12-20)
- **What:** [tear](https://github.com/anomalyco/tear) (`@anomaly/tear`, latest 0.4.0 on npm) becomes the project's testing approach. It runs model tests (seeded action sequences against the real app, checked at quiet) and property tests (generated inputs against a rule). Failures shrink to a minimal case and replay exactly from a token. The owner's view: unit tests and the existing ways of testing are not good enough anymore.
- **Old tests:** a tear model or property test replaces an existing Bun test wherever it covers the same risk better (stateful, sequence, concurrency and input-heavy areas), and the replaced test is deleted. Pixel and tree parity, performance and startup gates stay as they are. This refines D-24's checks and the E2E-first rule; it does not drop E2E: tear's model tests drive the real binaries and the real WASM build.
- **Generated, not enumerated:** scx is building blocks for other people's apps, so its edge cases cannot be listed by hand. Tests generate the apps and their use (trees from the primitives and the schema, op and edit streams, events, timers, reloads) and check rules that must hold for every app; hand-written fixtures are kept only as pinned regressions and for the parity and performance gates.
- **Order:** tear comes before Phase 2 M7, so the Phase 2 report cites the new tests. Fable writes the adoption design first (AGENTS.md); workers build it.

**D-63. Tests generate apps and check rules that hold for every app.** (2026-12-20)
- **Why:** scx is building blocks for other people's apps; hand-picked fixtures cannot cover what apps will do (the owner's requirement, D-62).
- **Design:** `plans/tear-adoption-design.md`, accepted with its recommendations: milestones T0 to T5, before Phase 2 M7.
- **Generators** are built from `schema/*.json`; a schema entry that is never generated fails the suite.
- **Rules** use the real code as the oracle (a fresh process, another backend, a full repaint, the checking mode), never a second implementation.
- **Reach (Q3):** TypeScript hosts and properties in Bun drive the real binaries (`--drive`, `scx-gen`), the WASM module and Helium. No C++ host library and no C++ binding to `tear_pbt.h` for now; reopen on the conditions in the design's section 6.
- **Browser (Q1):** tear's browser host is not used (D-49 stands). A tear host drives Helium through our own CDP client on the page's virtual clock; nothing is gated on it until its replay rate is 100%.
- **Planted bugs (Q2):** a CMake option `SCX_PLANTED_BUGS`, on in the debug and asan presets only, with a fault chosen by `SCX_PLANT_BUG=<name>`; a lint check fails if a release preset defines it. Every rule is seen to fail on its plant on every commit.
- **Clock:** one clock per trial, the engine's; time is recorded input. `TEAR_DET` stays unset (Q9).
- **A failure** shrinks to a small app, printed as `app.tsx` and `script.json`, plus the op list when it is below JS (Q6), and is pinned. If `tear export` output does not pass Oxlint, tokens are kept in a pins file and replayed from one linted test (Q5).
- **Runners (Q7):** the interpreter app on every commit; printed TSX bundled nightly.
- **Deleting a test (Q4):** only with a recorded planted-bug failure of the rule that replaces it.
- **Runs and version (Q8):** fixed seed per commit, dated seed nightly; `@anomaly/tear` pinned exactly (0.4.0).
- **Not proven by generation,** and kept: pixel and tree parity, goldens, GPU and driver differences, real input, performance, startup, memory.
- D-18 is not edited: for a generated test, its "failure list before code" is the list of rules and planted bugs.
- **T0 results (install, wiring, the first rule):** `@anomaly/tear` 0.4.0 pinned; `test:tear`, `test:tear:plant` and `test:props` in CI on windows-latest, macos-latest and the ubuntu wasm job (each under 10 s there). The value generator covers 176 labels (63 props and 18 shorthands, valid and invalid, and 14 tokens) from `schema/generated`, and fails when one never appears. Rules `invalid-stops-at-call-site` and `valid-writes-apply` run in-process on the WASM module and catch their plants, shrunk to `fontSize = 1e+31` and `width = 0`; both tokens replay the same failure on Windows and the Mac. The first rule found three real bugs in `packages/solid/src/props.ts`, fixed and pinned: a refused style had already written an `unset` op; props with no limit accepted numbers past the engine's 1e30, so the decoder refused the batch; a u32 prop took a fraction. Windows: lint 0, e2e 706 pass, 0 fail; Mac (M3 Pro): lint 0, tear steps 0.4, 1.2 and 2.3 s, nightly profile 14 s, e2e 719 pass, 0 fail. Open: an integer color outside 0 to 2^32 - 1 is wrapped, not refused (T1 refuses it).
- **T1 results (the app generator, the printer, mount rules):** a generated app is a flat node list built from `schema/generated` (2,000 apps: 54% depth 3 or more, 66% with a clip, 73% a transform, 68% an absolute node, every text class at least 12%, 8.6 nodes on average, none invalid); `gen-app` interprets it on V8, JavaScriptCore and WASM; `print-app.ts` writes it as `app.tsx`, which is bundled, type-checked and must give the interpreter's tree. `scx-app --drive` feeds stdin steps to the existing `ScriptMachine`; CMake option `SCX_PLANTED_BUGS` (debug and asan presets only, refused by the build-flags lint for a release preset). Rules `valid-never-fails`, `layout-sane`, `backends-agree` and `replays-exactly` pass on wasm and native V8 (Windows) and wasm, native V8 and native JavaScriptCore (Mac); a fixed batch of 20 apps has the same tree hashes on both OSes. Six plants (two in C++) each fail their rule, shrink to a printed app of 1 or 2 nodes and replay. Integer colors outside 0 to 2^32 - 1 are refused at the call site. No new product bug was found; the generator found two harness bugs. Per-commit tear time, after sharing one observation per app between the three rules that read it: Windows CI 147 s, macOS CI 177 s, ubuntu 48 s (target 4 minutes). Windows e2e 716 pass, 0 fail; Mac e2e 729 pass, 0 fail, `test:asan` 258 pass, 0 leaks.
- **T2 results (edits, pixels, hits, metamorphic rules):** an edit generator (insert, remove, move, reorder, style, text, primitive swap, press, with keyed moves, reparents and slot reuse); `snap` (SHA-256 of the offscreen render target and the path that drew it) and `hit` drive steps; `scx-gen` runs a spec through the C++ builder, `Cx` and the Reconciler, and under ASan. Rules `edits-equal-fresh`, `retained-equals-full`, `paint-props-move-nothing`, `absolute-is-independent`, `clip-holds`, `hit-agrees-with-boxes`, `nothing-left-behind`, `backends-agree-cpp`, and Rune's metamorphic relations `translate-invariant`, `wrap-invariant`, `invisible-changes-nothing` and `disjoint-order-free` (byte-exact in one process: max channel delta 0, 0 pixels differ). 17 plants, each caught, shrunk to at most 4 nodes and replayed; `stale-paint-mark` (the M6 bug class) is proven by the nightly run, since it takes about a minute per proof on a runner. Real bug found and fixed: a destroyed node stayed attached to its Yoga parent, so an auto-sized parent kept the removed child's size (`engine/tree/src/layout.cc`, pinned in `tools/tear/pins/`). Rule files and plants run side by side (cores - 1, at most 4). Per-commit tear time in CI: Windows 165 s, macOS 210 s, ubuntu 60 s. Mac (b462f49): lint 0, e2e 740 pass, 0 fail, `test:asan` 261 pass, 0 leaks; snapshots cost 66 ms each.
- **T3 results (input and timers):** two model tests on generated apps, `models/input.tear.ts` (taps, bursts, removed nodes, handlers that throw, remove or add) and `models/timers.tear.ts` (ties, zero delays, intervals, clears, callbacks that set timers), 50 runs each per commit on WebAssembly and every native backend present. 14 new plants, each caught, shrunk and replayed. Fixed: WebAssembly kept only the first dispatch error; it now counts every one with bounded state, and a step reports its own throw. Fixed since: a tap on nothing entered JS twice because a scripted or headless run pumped JS after all input, with or without records (the router makes none for it); it now pumps only when a frame is wanted, as a window does. Open: macOS rules take about 235 s of the 240 s budget; `[timer-wakes-loop]` missed its 150 ms limit once on a hosted macOS runner (263 ms) and passed on the rerun. Windows (46a9a9a): lint 0, all tear steps pass, e2e 729 pass, 0 fail. Mac (9820234): lint 0, all tear steps pass, e2e 742 pass, 0 fail, `test:asan` 261 pass, 0 leaks. CI on 46a9a9a: all green except the macOS plants job, never given a runner; it passed on de7ab68, the commit before.
- **T4 results (reloads on generated apps):** `models/reload.tear.ts` with one rule, `reload-leaves-nothing`: after a reload the tree (ids included), timers, handlers, events and picture equal a fresh run of the new app and nothing of the old app runs; a failed reload (syntax error, top-level throw, loop, half-written file) is reported `kept` and leaves the old app working. 50 runs per commit on every native backend. Headless `--dev` did not reload before; the drive step `reload-check` and the window now call one function, `dev_poll`. Six plants, one per part of the rule; the real M6 bug is caught 20 of 20 times. No product bug found. CI has four tear parts per OS: `rules`, `models`, `plants`, `reload-plants`. Windows: lint 0, all tear steps pass, `test:asan` 0, e2e 731 pass, 0 fail (at 977870b; after 8661471, a browser-helper fix, lint and the two test files that use it). Mac (8661471): lint 0, all tear steps pass on V8 and JavaScriptCore, e2e 747 pass, 0 fail, `test:asan` 261 pass, 0 leaks. CI on 8661471: every job that ran passed; macOS `check`, `tear rules` and `tear reload-plants` never got a runner in two attempts. Not proven or unexplained: the plants are only shown failing on V8, the first backend checked; a looping bundle is skipped on JavaScriptCore (D-44); the reload plants hung once on Windows for over eight minutes (then 10 of 10 there and 5 of 5 on the Mac passed); one browser test stalled once for 240 s.
- **Tear runs in its own CI jobs (owner, 2026-12-21).** The tear steps left the `check` job so they no longer lengthen it; everything still runs on every commit (rules, model tests and every plant except the nightly-only ones). Layout in `.github/workflows/ci.yml`: a `tear` job over os (windows-latest, macos-latest) x part (`rules`: `test:tear` then `test:props`; `plants`: `test:tear:plant`), each building native debug (the debug presets carry `SCX_PLANTED_BUGS`; macOS also builds mac-debug-jsc) and wasm-release plus `web:build`, and uploading `.tear-failures/` and `artifacts/tear` as `tear-<part>-<OS>` on failure. The ubuntu `wasm` job keeps its WASM-only tear steps. The setup (Bun, CMake, LLVM, `bun install`) is the composite action `.github/actions/setup-native`, used by `check`, `asan` and `tear`, so the pins live once (the ubuntu job installs a different LLVM archive and keeps its own steps). Measured step times (CI runs 50857969609 and 50869047620, Windows and macOS hosted runners; the first run had two jobs per OS, `rules` and `models-plants`): `test:tear` 41 s and 37 s on Windows, 40 s on macOS; `test:tear:plant` 184 s and 140 s on Windows, 206 s on macOS; `test:props` 174 s and 151 s on Windows, 170 s and 184 s on macOS. A first layout with `test:tear` and the plants in one job put macOS at 246 s, over the 240 s budget, so the layout above moves `test:tear` to the `rules` job: the sums are rules 188 to 215 s on Windows and about 224 s on macOS, plants 140 to 184 s on Windows and 206 s on macOS. Each job's builds (native 202 to 272 s on Windows, 76 to 104 s on macOS, JavaScriptCore 87 to 121 s, WebAssembly 94 to 160 s) are outside the tear steps. The macOS jobs often wait for a hosted runner and are cancelled ("not acquired"; the `check` job was cancelled this way twice in these runs); that is runner capacity, not a result. The dispatch-error fix of the same day (WebAssembly kept only the first dispatch error; native was right) is in the T3 results of `tools/tear/README.md`; `throw-once` is now one assertion on both backends.
- **T5 results (2026-12-24; tools/tear/README.md has the lists and numbers):** 25 replaced-test proofs: 5 rows where tear also caught the plant, 16 where it is blind or checks less, 4 where the old row did not catch it; all old tests stay (D-65). Moved content has the 2-level cap; the planted half-pixel move still fails, by up to 95 levels. A replay that printed different tokens was two WebAssembly runs alive at once; five runs now print one token and it fails the same way in five new processes. The idle and timer rows gate on waits that ran to their limit (never more than the deadlines), JS entries and frames; raw wake counts include other programs' messages and are only printed. The `[memory-growth]` stall was Helium's built-in uBlock Origin cancelling a new tab's script while it started (3 of 8 fresh browsers on demand); the harness turns extensions off (0 of 200 tabs). The native jobs are one reusable workflow, `native.yml`, called by `ci.yml` for Windows and `macos.yml` for macOS, with five tear parts; the Windows `rules` and picture steps together took up to 239 s, and are now two jobs, `rules` at 122 s and `pictures` at 51 s.
- **T5 part 3 (2026-12-24; tools/tear/README.md has the table):** tear now catches the planted bugs of overflow, repaint, bad edits, dropped events, timers, the empty slot and a missing dev bundle, at seed 1 and five other seeds (the bad anchor at four of the five). Writing the rules found one product bug: a batch dropped after a flush left its flushed chunks to apply with the next commit; `Host.discardChunks()` drops them now. Review then found the rule that was still broken: a dropped batch drops exactly its own ops, and every batch committed before it still applies. Batches committed by timers with no frame between were lost when the next one flushed or failed. Both hosts now apply what has committed before they flush or discard. A refused chunk no longer stops the app unless its batch commits. Tear still has no rule for the frame number, and only the C++-builder comparison sees float bits and lone surrogates. All old tests stay.
- **T5 part 3, checks and speed (611d217, 2026-12-27):** Windows e2e 737 pass, 4 skip, 0 fail; Mac (M3 Pro) lint 0, all tear steps pass, `test:asan` 261 pass, 0 leaks, e2e 750 pass, 11 skip, 0 fail, JavaScriptCore suites 223 pass, 5 skip. Release builds of 1fc51c5 and 611d217, interleaved, medians, show no change outside the run-to-run spread. Windows (8 rounds, D3D11, immediate present): signals work p50/p95/p99/max 0.584/0.731/0.857/1.172 ms before and 0.584/0.727/0.858/1.123 ms after; live p95 0.595 and 0.586 ms; the 10,000-op batch 1.098 and 1.026 ms; hello startup about 140.5 and 140.8 ms; hello private working set 20.7 to 21.4 MB and 20.9 to 21.3 MB. Mac (5 rounds, 120 Hz): signals work p95 0.247 and 0.248 ms; live p95 0.188 and 0.190 ms; the batch 0.474 and 0.472 ms; hello startup 76.7 to 78.5 ms and 76.8 to 78.9 ms; stress footprint 293.25 and 293.03 MiB. Allocations per frame are the same on both. Not measured on the Mac: idle CPU, peak memory and memory after long use.
- **Tap on nothing, speed (ab57e40, 2026-12-27):** 5,000 headless taps on the Windows release build, 7 interleaved rounds, medians: on nothing, 10,000 JS entries and 54.2 ms before, 0 and 51.9 ms after; on a Pressable, 20,000 entries on both and 146.0 and 146.6 ms. A window never ran the changed code. Mac (M3 Pro, mac-release, 7 rounds, against e1066d9): on nothing, 10,000 entries and 40.7 ms before, 0 and 38.0 ms after; on a Pressable, 20,000 entries on both and 108.6 and 109.1 ms.
- **A flush no longer lays out, speed (8ea96a1, 2026-12-27):** Windows release builds of ab57e40 and 8ea96a1, interleaved, medians, no change outside the run-to-run spread. 6 stress rounds (D3D11, immediate present): signals work p50/p95/p99/max 0.565/0.722/0.852/1.212 ms before and 0.562/0.723/0.839/1.150 ms after; live p95 0.579 and 0.568 ms; allocations per frame p50 194 and 50 on both. Hello startup, 3 rounds of 20: 141.8 to 142.4 ms before and 141.7 to 142.3 ms after. Memory was not measured. Mac (M3 Pro, 8ea96a1): e2e 683 pass, 72 skip (60 need the WebAssembly build, which was missing), and 4 timeouts that passed when rerun; the timeouts match periods when the Mac slept with its lid closed. `test:tear`, the models and `test:props` pass on V8, JavaScriptCore and WebAssembly; `test:asan` 261 pass, 4 skip, 0 leaks. Speed was not measured on the Mac.
- **T5 parts 1 and 2 on the Mac (426853c, M3 Pro, 2026-12-27):** e2e 750 pass, 11 skip, 0 fail with fresh release builds; the JavaScriptCore suites 223 pass, 5 skip, 0 fail; `test:asan` 261 pass, 0 leaks and the tear steps pass (asan, models and props on e388d67). The macOS release presets had not compiled since T3 (an unused lambda capture in `timers.cc` when `SCX_PLANTED_BUGS` is off); fixed, and the `check` job now builds the release presets of its OS. An earlier run with 64 failures was the Mac asleep with its lid closed on battery, which `caffeinate` does not prevent.

**D-64. Cross-machine pixel tolerance follows Rune; a CPU reference renderer comes after Phase 2.** (2026-12-20)
- **Tolerance:** comparisons of pictures across machines, adapters or backends use a per-channel cap and zero outlier pixels, as Rune does (`research/24-reference-renderer.md`): no pixel may differ by more than the cap, and no average or percentage is used. The cap is measured per adapter (hardware D3D11, WARP, Metal, Chromium's D3D12 for WASM) on the existing goldens and the generated corpus before the switch, recorded with the adapter, and never raised to hide a geometric or texel mismatch. The measurement and the switch are part of tear milestone T5. Same-process and same-machine comparisons stay byte-exact, except as the next point says.
  - **Measured 2026-12-27 (tear T5b, `tools/ref`).** Worst delta on the 35 goldens: hardware D3D11 and D3D12 0, WARP (both backends, here and hosted) 2, hosted macOS 2. On 2,000 generated apps against hardware D3D11: D3D12 0; WARP 4, with three apps over 2 (one a box about 300,000 px tall, where the RTX is 4 levels from the exact value; two with three or four antialiased edges on one row). Caps are in `tools/ref/caps.json`; the owner decided on 2026-12-28 (next point).
  - **The goldens switch now (owner, 2026-12-28: "Switch now"):** no golden pixel may be more than the adapter's cap off, at most 2 levels, instead of D-57's 0.5% share. It covers `goldens.test.ts`, `paint-lab.test.ts` and the WebAssembly script pictures against native; a golden is never written from a software adapter. The planted half-pixel move (80 pixels over, worst 84) and one altered pixel fail it, and passed under the share. The tall-box edge is a bug in the engine and is fixed on its own. The two apps with several antialiased edges on one row (WARP 3 levels off, the RTX within 1 of the exact value) stay an open finding in `tools/ref/README.md`; the cap is not raised for them. Rejected: waiting until they are explained; keeping the share. **Closed on 2026-12-30:** the cause was the box shader's interpolated offset from the box's center. It now takes the offset from the pixel's own position (`engine/gpu/README.md`, row 16), and WARP is within 2 of the RTX on all 2,000 apps.
- **Moved content (owner, 2026-12-23: follow Rune):** `translate-invariant` allows 2 levels per channel and zero pixels over that, on every adapter, as Rune's `gpu_metamorphic` does (`crates/rune-ref/tests/differential.rs`, fe9b5cfd). Rune allows the same for a full-viewport clip. `invisible-changes-nothing` and `disjoint-order-free` stay byte-exact, as in Rune. `wrap-invariant` has no equivalent there and stays byte-exact. Reason: hosted WARP rounds one pixel of a moved rounded box one level differently. The planted half-pixel bug differs by up to 95 levels and must still fail the rule. The cap is not raised to make a run pass.
- **CPU reference renderer:** an independent CPU evaluator of the engine's draw formulas, compared with the GPU renderer on generated scenes (Rune's `rune-ref`, after Vello's `cpu_gpu_differential`), is its own milestone after Phase 2 M7, designed before it is built. It is the check for "every path agrees but the picture is wrong", which the D-63 rules cannot catch.
  - **Scope and start (owner, 2026-12-30):** all of `plans/cpu-reference-renderer-design.md`, R0 to R5. R5 (the numbers paint gives the GPU, checked from the tree) is included, as the last step. Work starts now, while the Mac part of Phase 2 M7 is still being measured, on `ci/*` branches; nothing of it is merged before the owner has accepted the Phase 2 report. Rejected: leaving R5 out; starting only after the report.
  - **One way of blending per GPU (owner, 2026-12-31: "One way per GPU"):** GPUs differ in how they blend into an 8-bit picture. The Mac (M3 Pro, Metal) keeps the source color of each draw exact; the RTX 5070 Ti and WARP fit a source rounded to 8 bits first, which the Direct3D 11.3 specification allows (section 17.5: blending at a precision equal to or higher than the output format's). So `tools/ref/caps.json` records for each adapter which of the two it does, with the measurement of both, and the reference blends the same way. The cap stays 2, and pixels that must match exactly still must. With the rounded way a pixel is exempt from the exact match when its source is within a quarter level of a rounding tie. An adapter without a record is compared with the exact way, and the run says so. Measured on 2,000 generated apps, apps that fail with the recorded way and with the other: M3 Pro 0 and 8, RTX 0 and 32, WARP 0 and 32. The Mac computes the 50 fixed scenes byte for byte as the PC does. This also explains the apps where the Mac and the RTX are 3 or 4 levels apart: each is within 2 of its own reference. Rejected: passing a pixel that fits either way (a weaker check); a cap of 4.
  - **What paint draws in the unclear cases (R5, 2026-12-31).** R5 compares the numbers paint gives the GPU with the node tree, and that showed cases no document settled. They were settled while building R5, by the agent and not by the owner, and the full text is in `engine/tree/README.md`.
    - The engine was wrong and is fixed: a border is at most half the smaller side of the box it is drawn on; a gradient turns with the picture under a scale that differs per axis, as a CSS transform turns it; a text whose size rounds to 0 draws no glyphs (it drew 1 px specks).
    - The engine is kept and now described exactly: `fill_level` shortens the fill, gradient, border and shadow, while the clip and the children keep the whole box; a box with no area draws no shadow; `gradient_to` needs `fill`; a `border_color` with alpha 0 is no border; radii are fitted to the box as drawn, after the scale; a shadow's rounded corners grow by the whole spread, as in Rune and not as in CSS, and are not fitted again; a shadow's sigma is at most 500 device pixels; a clip's radius comes from the clip that supplies all four edges, otherwise it is the larger one.
    - Known defect, kept: a square clip that shares a corner with a rounded one shows its content in that corner. The fix needs a clip radius per corner.
    - The rule does not see a glyph that is misplaced by less than the whole-pixel allowance (2 px per axis, 3 for mirrored text), glyphs out of order within a line, or the texels of a mirrored glyph drawn unmirrored inside that allowance.

**D-65. Old tests stay, CI counts wakes, and macOS CI runs on a schedule.** (2026-12-23)
- **Old tests (owner: "Keep all, fill the gaps"):** no old test is deleted, including the 4 whose planted bug tear also caught (`plans/tear-replaced-tests.md`). Tear is taught to reach the bugs it missed, starting with repaint and op-buffer overflow. This replaces the deletion part of D-62 and D-63 (Q4). Rune also keeps its targeted tests next to its generated ones.
- **Timing rows (owner: "Count wakes, keep CPU local"):** in CI, `[idle-no-js]`, `[no-dev-no-cost]` and `[timer-wakes-loop]` check counts of wakes and JS entries. Their CPU and wall-time limits are unchanged and are checked on the owner's PC and Mac only, because hosted macOS runners are shared and slow. Rune's tests also assert wake counts and deadlines.
- **macOS CI (the owner left this choice to the agent):** Windows and Linux jobs run on every commit. The macOS jobs run in their own workflow every 2 hours on master, skipped when the last successful run already covered that commit, and by manual dispatch. This changes the 2026-12-21 rule in D-63 for macOS only. Reason: hosted macOS jobs often never get a runner, so a commit showed red with no test failed. Rune runs its macOS tests this way. The cost is that a Mac-only bug can appear hours after its commit, so each milestone is still verified on the owner's Mac before it is merged.

**D-66. No demo is shown until all the features are built.** (2026-12-27)
- **Owner:** "I want this to be done properly, no shortcuts, have all features built before we show anyone." No early showcase is built from what the engine can do today, and there is no deadline.
- **Order:** the plan's phases stay in order. The full demo (complex, well designed, one Solid codebase on Windows, macOS and in the browser) comes after Phases 3 to 5: text and editing, interaction, and accessibility, images and custom drawing.
- **Open:** whether Phase 6 (installers and updates) also comes before the demo.

**D-67. Yoga is patched so an edited layout equals a fresh one.** (2026-12-28, extended 2026-12-29)
- **Owner:** "Carry the patch", after seeing the numbers below. A dependency in `deps.lock.json` may name one patch file, applied to a clean copy of its source; a patch that no longer applies fails the configure step.
- **Why:** Yoga 3.2.1 treats sizes within 0.0001 as equal in its cache, so an edited tree can differ from a fresh one, and the error adds up over rows: a box going from 200 to 200.009 points with 2,000 rows of 1% puts the last row 0.10 points off, with 5,100 pixels more than 2 levels wrong. With the patch the difference is 0. `edits-equal-fresh` fails on some nightly seeds without it.
- **Cost (Windows, release, 7 rounds, medians, 200 edits on 6,552 nodes):** padding edits 1,611 ms before and 1,631 ms after (8.06 and 8.15 ms each); text edits 579 and 584 ms; width edits 574 and 579 ms. Edits below the tolerance cost more (1,097 and 1,632 ms) because that work was wrongly skipped. The stress scenes and hello startup show no change outside the run-to-run spread.
- **Rejected:** leaving the error as a known limit; patching only the cache's four comparisons (text rows stay wrong); proposing the change upstream (not now). Upgrading does not help: 3.2.1 is the latest release and Yoga's main branch (d2023f7) keeps the tolerance. Taffy and Rune's `rune-layout` compare exactly.
- **How it is built:** the patched source is a folder of its own, named by the hashes of the archive and the patch, so a changed patch never reuses old source.
- **Extended (a255ae0, 2026-12-29):** random edits found more cases, all in Yoga itself, where an edited tree differed from a fresh one: a flex basis kept from an earlier layout, baseline alignment, a maximum width below the minimum, and text that wraps (which scx does not have yet). A node with children now keeps the visits of its last layout (at most 256) and answers from them only while they repeat in the same order. A text is answered from an earlier layout only for the same question, unless it is marked as having one size. `engine/tree` marks its one-line text; **text that wraps in Phase 3 must not be marked.** Forgetting the mark costs time, not correctness.
- **Owner's choice (2026-12-29):** merge this version, with about 200 more patch lines (it ended at 309 added lines, from 15), slower full layouts and about 5 MB more in the stress scene, instead of keeping the known differences.
- **Proof:** 0 differences in 10 million random cases in each of 8 modes with one-line text, and in 1 million in each of 8 modes with wrapping text and with both kinds mixed. The layouts of fresh trees did not change. `scx-layout-fuzz` and `tools/e2e/layout-fuzz.test.ts` keep checking it on every commit; the test fails with both earlier patches.
- **Cost of the extension (Windows, release, 3 runs, medians, against f8cff21):** a first layout takes 0 to 7% longer, and 12% longer with 10 levels of nesting (35.6 to 39.7 ms). An edit that lays out everything (root padding, window resize) takes 5 to 9% longer, about 0.3 ms more on 6,552 nodes (5.2 to 5.5 ms), and a padding edit with 3,000 siblings 23% longer (1.9 to 2.4 ms). Text edits are 9 to 13% faster in most trees and 5% slower with 3,000 siblings. Width edits are level, except 4% slower with 3,000 siblings and 12% slower with 10 levels (0.24 to 0.27 ms). The stress scenes keep their frame times; private memory went from 116.1 to 121.0 MB (signals) and from 102.7 to 106.6 MB (live). Not measured on the Mac.
- **Rejected for the extension:** clearing old results before every layout (500 baseline rows cost 8.3 ms per edit); exact reuse for all text (full layouts 7 to 8% slower again, because every text is measured again); Yoga's own later fixes abc8ae8a and 6fff7953 (they change fresh layouts, and random cases still differed).
- **Still open:** percent padding and percent minimum widths can still differ after an edit; the scx schema cannot produce them. Very deep nesting of growing boxes (about 40 levels) is extremely slow in Yoga, with and without the patch. The fuzzer hit an access violation twice on this PC during very long runs, never again and never in the same runs on hosted machines (52564045693); the cause is unknown.
- **Mac checks (M3 Pro, 2026-12-28):** run on 6af113e, which has this patch, the golden switch and the parked tall-box fix (D-68), not on the merged commit. Lint exit 0; e2e 829 pass, 11 skip, 0 fail; `test:tear`, the models and `test:props` pass; `test:asan` 261 pass, 4 skip. Stress work p50 and p95 did not change (signals p95 0.251 and 0.249 ms, live 0.191 on both). Paint of the static scene was 11% slower (0.220 and 0.245 ms p50), as on Windows, where the cause is the tall-box fix. Startup, the pictures and the merged commit on its own were not measured on the Mac.
- **Mac at the Phase 2 milestone (2026-12-30 and 31):** fd20c74, which has this patch without the tall-box fix, holds every limit against 89341b1: stress `work` p95 0.256 ms (signals) and 0.198 ms (live), paint p95 0.286 ms, startup 74.4 and 77.2 ms, and 2.2 to 2.6 MB more in the stress scene. The patch was not timed alone. `plans/phase-2-report.md` has the tables.

**D-68. The checks run in parallel, and the Mac is timed at milestones only.** (2026-12-28)
- **Owner:** wants development to move faster, and chose all four changes below after seeing where the time goes. No test is removed or weakened by them.
- **Where the time went (2026-12-28):** the CI job `check` took 28 to 45 minutes while every other job took at most 11, because it ran E2E (10 to 19 minutes) and lint (10 to 16 minutes) one after the other. clang-tidy reads about 230 files one at a time on one core. 21 of the last 60 commits on master changed only Markdown and ran every job. On the Mac, steps waited in the shared queue for much longer than they ran.
- **Changes:** clang-tidy runs in parallel; lint and the release builds leave the `check` job; a push that changes only Markdown starts no CI run; E2E files run in parallel, except those that measure speed or memory.
- **Timing:** every change to shipped runtime code is still timed on the PC before it merges. The Mac is timed at milestones, not for every change. This replaces the rule of timing both machines before a merge, for this project only.
- **Tall boxes are parked:** the fix for edges of boxes that go more than 4,096 px off the window (one of 2,000 generated apps, app 1855) is correct but slows paint, so it is not merged. The last version costs about 3% on the 5,000-node scene (0.413 to 0.428 ms p50, 12 rounds, slower in 11), down from 11%. The work is on the branch `ci/tall-box-edges`. It comes back before the DAW needs long scrolled content. **Less of it is left (2026-12-30):** the shader change noted in D-64 removed most of the error with no measurable cost in paint time (5 rounds). The worst edge on the RTX is now 2.0 levels off at 300,000 px (9.2 before) and 1.2 at 100,000 px (2.2 before), and up to 20,000 px it is exact to rounding.
- **Result (2026-12-28, the PC held to 8 cores):** the full lint went from 449 to 70 s (one run before, three after), and `bun run lint:changed` takes 11 s for one source file and 58 to 60 s for `geometry.h`, which 142 of the 209 files include. E2E went from 532 to 446 s (median of five runs in a row, all green, with the same 762 tests); the files that run alone take about 420 s of that, mostly `dev` (133 s), `stress-daw` (103 s) and `fuzz` (79 s). A whole CI run went from about 35 to between 17 and 22 minutes; the speed of the hosted runners varies.

**D-69. Our work never takes the whole PC.** (2026-12-28)
- **Owner:** all 24 cores is too much, "maybe 12 or 8", because other things run on the machine too. Weigh every decision about builds, tests and workers with this in mind.
- **Limit:** everything we run on the Windows PC uses at most 8 of its 24 logical cores together, also when it looks idle, and at most 6 while the owner is using it (4 until 2026-12-30, when the owner raised it). This covers lint, builds, tests and all workers, so heavy jobs run one after another.
- **Defaults:** on a developer machine the tools start at most 8 processes and never more than half of the logical cores. CI uses all the cores it has. The Mac keeps its own sharing rules (one heavy job at a time).
- **Cost:** checks take longer than they could. Move heavy checking to CI where that gives the same proof.

**D-70. Lint checks what changed before a commit, and everything before a merge.** (2026-12-28)
- **Owner:** approved after seeing where lint spends its time. This changes the rule that the full lint passes locally before every commit (D-24, D-25).
- **Before a commit:** `bun run lint:changed` must exit 0. clang-tidy checks the changed C++ files and every file that includes a changed header; the other linters take seconds and still check everything. A change to the lint or build configuration runs the full clang-tidy.
- **Before a merge to master:** the full `bun run lint` must have passed in CI on exactly the commit that is merged. Commits that change only Markdown need no CI run (D-68).
- **In force** since the command is on master (f8cff21).
- **Why:** clang-tidy is nearly all of the 10 minutes. In a sample of 18 source files its deep analyzer (`clang-analyzer-*`) took about 70% of the time (60.5 s with it, 18.9 s without; one file failed in both). No check is switched off.
- **Rejected:** clangd-tidy as the main check, because it silently leaves out checks that clangd does not support; `bun lint` instead of Oxlint, because it covers only JS and TS, where Oxlint already takes under a second, and it follows Oxlint 1.87's rules while we use 1.97.

**D-71. A launcher is the second app on the engine.** (2026-12-29)
- **Owner:** wants a tool like Switchblade (a keyboard launcher by Kit Langton, written in Blood), cross-platform and written on scx, also to test scx by using it every day.
- **When:** alongside Phases 3 to 5. Phase 2 is finished first, then the launcher grows as each engine feature lands. The DAW stays the main app.
- **How:** a Solid UI with typed C++ services (D-17), so it tests the path the DAW will use. The owner accepted that the program is larger than a C++-only one (40.6 MB against 12.3 MB for the hello examples on Windows, uncompressed).
- **Platforms:** Windows and macOS first. Linux follows when scx supports it.
- **First version:** open apps, quick answers, clipboard history, file search and window snapping.
- **Rejected:** building it after Phase 5 in one go; building only what it needs before anything else; a C++-only UI; adding Linux to scx first.
- **Name, place, shortcut, showing it (owner, 2026-12-31):** it is called Scx-launch and lives in this repository until the engine's API is stable. The default shortcut is Alt+Space on Windows and Option+Space on macOS, and the user can change it. D-66 covers it: nothing is shown or released until all engine features are built. Rejected: its own repository; Ctrl+Space on both; Cmd+Space on macOS (Spotlight's shortcut); showing it as soon as it is good.
- **Plan and open questions:** [plans/launcher.md](../plans/launcher.md).

**D-72. Phase 2 is closed.** (2026-12-31)
- **Owner:** accepted `plans/phase-2-report.md` (03ebb23). Every exit criterion holds on Windows, in Helium and on the Mac.
- **Consequence:** the CPU reference renderer (D-64) may now be merged, once its steps are reviewed and green in CI. Phase 3 starts with a written design, together with the launcher's first step (D-71).
- **Still open:** the items at the end of the report. One is not settled by the measurements: with 64 changed items per frame, the box shader fix may cost up to about 0.016 ms p95 on the Mac (limit 2 ms). Rejected: repeating that measurement before closing the phase.
- **Phase 3 design (owner, 2026-12-31):** Fable 5.2 writes it at medium effort, as a document the owner approves before any code. Rejected: Opus writing it, with or without a review by Fable.

**D-73. The Phase 3 design is approved.** (2026-12-31)
- **Owner:** approved `plans/phase-3-design.md` (text, editing, IME) and answered its six questions. Code may start, in the order of its section 6: the parts that Scx-launch needs come first.
- **Large fonts:** Chinese, Japanese, Korean and color emoji come in optional font packs that an app adds to its manifest. Arabic, Hebrew and Devanagari are always included. Without a pack, a desktop app falls back to a system font and the browser shows empty boxes. Text is promised to be identical everywhere (D-15) for the fonts an app declares, not for system fonts. Rejected: system fonts first; including everything in every app (about 21 MB more).
- **Color emoji:** vector emoji (COLR v1), drawn by the raster library that comes with HarfBuzz. This changes D-15 for color glyphs only. Experiment E1 has to pass first; if it fails, the result goes to the owner. Rejected: bitmap emoji; one-color emoji for now.
- **Windows text input:** Text Services Framework. Experiment E4 comes before its main code. If it stalls, IMM32 is the way back and the owner decides. Rejected: IMM32, which has no voice typing according to two open bug reports; IMM32 now and the other later.
- **`Text` wraps by default,** as on the web and in React Native. M2 measures the cost in `stress-daw` and reports it before it is merged. Rejected: one line unless a prop is set.
- **Text cache (changes D-46):** the wrap width is not in the shaping key. Shaped text and line breaks have separate cache levels under the same 8 MiB (D-48). Rejected: one key that includes the width.
- **V8 inspector (corrects D-44):** Phase 6, not Phase 3.

**D-74. One background thread for services, and Fable reviews the service bridge.** (2026-12-31)
- **Owner:** the engine may have one background thread per app for slow system work behind typed services (D-17), such as listing the installed apps. This is the decision that D-58 H asks for. It sleeps when there is nothing to do, and it never touches the tree, the JS engine or the window. Rejected: no thread, which freezes the window while the work runs.
- **More threads** need a new decision. Rune keeps up to two shared threads ready and starts more when all are busy.
- **Review:** Fable 5.2 reviews the bridge and its failure list (`plans/launcher-l1-design.md`, sections 4 and 7) at medium effort before it is built. This covers that one review.
- **Result (L1b, 2027-01-01):** built as `engine/services`, whose README has the rules for a service. Calls that wait at the end of a run, and the thread's own end, have 1 second together; then the process ends. A cancelled call that nobody catches stays an error. The promises are checked by `tools/e2e/services.test.ts`, which also runs under both sanitizers, and by the tear model `service-settles-once` with ten planted bugs.

**D-75. SheenBidi carries one fix from its own main branch.** (2026-12-31)
- **What:** SheenBidi 3.1.0 gives some white space and isolate controls the wrong direction after a tab (issue 63). Upstream fixed it in commit 180f3b8 (2026-12-07), and 3.1.0 is still the latest release. `third_party/patches/sheenbidi-l1-reset.patch` has that fix and nothing else, built the way D-67 set up.
- **Why:** without it 734 of the 770,241 cases of Unicode's BidiTest.txt are wrong; with it none is (`[bidi-conformance]`).
- **Ends:** with the first release that has the commit. Recorded by the agents, because every carried patch needs an entry; the owner was told on 2027-01-01.
- **Where M1 differs from Unicode's line break file on purpose:** a line never breaks inside a grapheme cluster (1,377 cases), and small kana follow CSS `line-break: normal`, not `strict` (142 cases).
