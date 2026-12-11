# Build tooling

| Command | What it does |
| --- | --- |
| `bun run configure [preset]` | `cmake --preset`, then copies `compile_commands.json` to `build/` for clang-tidy |
| `bun run build [preset]` | `cmake --build build/<preset>` |
| `bun run smoke [preset]` | runs `build/<preset>/bin/scx-smoke` |
| `bun run test:build` | end-to-end tests of `cmake/Deps.cmake` (wrong hash, missing entry, malformed JSON, download failure, ...) |

The default preset is `win-debug` on Windows and `mac-debug` on macOS. Presets: `mac-debug`, `mac-release`, `mac-asan`, `win-debug`, `win-release`. The plan's `headless`, `wasm-release` and `spike-jsc` presets arrive in M2, M4 and M3.

On Windows the wrapper finds Visual Studio with `vswhere`, runs `vcvars64.bat` once and gives that environment to CMake, Ninja and clang-tidy (`msvc.ts`). It needs CMake 4.4 or newer: it tries `SCX_CMAKE`, then `PATH`, then `C:\Program Files\CMake\bin\cmake.exe`, and takes the first that is new enough. Visual Studio's bundled CMake is older and is skipped.

## Dependencies

`deps.lock.json` pins each dependency by version, URL and SHA-256. `scx_dependency(<name>)` in `cmake/Deps.cmake` downloads it, checks the hash and fails with a message on a mismatch. A new entry needs the hash of the file as published: download it once, run `sha256sum`, and review it before you commit.

## V8 (D-28)

`.github/workflows/v8.yml` builds `v8_monolith` and publishes it. V8 is never built in the app build.

1. Open Actions, choose **v8**, and press **Run workflow**. The `v8_tag` input defaults to 16.0.141.13, the V8 in Chrome Stable 160.0.8195.19 (chromiumdash `fetch_version` reports it as `v8_version`). Use another tag if you need one.
2. Wait for both jobs (macOS arm64 and Windows x64). The `publish` job creates the release `v8-<tag>`. It fails if that release already exists, so a published file never changes under its hash.
3. The release has `v8-<tag>-macos-arm64.tar.gz` and `v8-<tag>-windows-x64.tar.gz`, each with `include/`, `lib/`, `args.gn` and `SHA256SUMS`. The release notes and the job summary list the SHA-256 of each archive.
4. In `deps.lock.json`, replace the `v8` entry: remove `"status": "pending-ci"`, and give each platform a `url` and `sha256` taken from the release. `scx_dependency` reads one flat `url` and `sha256` per entry today, so the milestone that links V8 (M3) must also teach it to pick a per-platform entry. Do not guess a hash.
