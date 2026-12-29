# AGENTS.md

## Project goal

Build a native, GPU-rendered C++ UI engine that SolidJS drives. The same Solid code runs as a native desktop app and in browsers, with no Electron and no webview. The first app on it is the DAW in https://github.com/jhomra21/daw-browser-convex.

## Decisions

Settled architecture and product decisions are in [docs/decisions.md](docs/decisions.md). Read it before you design, plan or implement anything, and follow it. Do not reopen a decision without the user's approval.

When something is unclear, not covered there, or you and the user may not agree, ask the user instead of assuming. Record each new decision in that file, not here.

For larger architectural design (a new subsystem, a change that crosses module boundaries, or anything that would add a decision to that file), consult Fable before you implement. This is the user's standing permission for that use. Fable starts at medium effort. It writes the design or reviews a plan as Markdown and never edits code; implementation goes to a cheaper worker.

The current plan is [plans/native-engine-plan.md](plans/native-engine-plan.md).

## Checks

After any C++ change, run `bun run configure` and `bun run build` first: clang-tidy reads the compile database that configure writes to `build/compile_commands.json`, and the build proves the code compiles. See [tools/build/README.md](tools/build/README.md). After any JS, TS or C++ change, run `bun run lint:changed` (Oxlint for JS and TS; anti-slop-cpp, clang-format and clang-tidy for C++, clang-tidy on what changed) and report its result. It must exit 0 before you commit. Before a merge to master, the full `bun run lint` must have passed in CI on exactly the commit that is merged (D-70). `bun run typecheck` and `bun run test:lint-rules` must also pass. See D-24 and D-70 in the decisions file and [tools/lint/README.md](tools/lint/README.md).

## Tear tests

Tear (D-63) property tests and models run on every commit with fixed seed 1; the nightly run uses the date as the seed. Each failure comes with a replay token; replay it before you fix it. Fix the cause, then pin the shrunk counterexample (see "Pinning a failure" in [tools/tear/README.md](tools/tear/README.md)). Run `bun run test:tear`, `bun run test:tear:models`, `bun run test:tear:plant` and `bun run test:props` after a change to the engine, the Solid renderer, the writer or the dev reload path. Never delete, skip or weaken a test or a budget to get a tear run green. A test is deleted only after the owner accepts it and a planted bug of its kind failed both the old test and the tear rule (`plans/tear-replaced-tests.md`). Planted bugs exist only in debug and asan builds. The Mac nightly is a local run: `bun run test:tear:nightly`.

## Reference Codebases

Use these codebases as references when you design APIs, code, solutions, or other programming work in this project.

- https://github.com/anomalyco/rune (Rune: native UI framework in Rust. It does what this project aims to do, in Rust instead of C++) [API design, syntax, and codebase organization]
