# scx-headless

Offscreen rendering and the replay tool, so every behavior can be checked without a window (D-18).

- `FrameRenderer` moved to `engine/scx` (`scx/frame_renderer.h`, target `scx::frame`) in Phase 1 M1; see `engine/scx/README.md`. This folder now holds `scx-ops-replay`, `scx-ops-fuzz` and `scx-layout-fuzz`.
- The offscreen target lives in `scx-gpu`: `gpu::Renderer::create_offscreen()` has the same adapter selection (`SCX_GPU_ADAPTER=warp` works), pipelines and readback as the windowed renderer, with no window or surface. The target texture is BGRA8Unorm, the format the window surface uses, so colors match.
- `scx-ops-replay`: reads binary op scripts, applies each record to one document and prints one JSON line per record: status (`applied`, `pending`, `rejected`, or `taken`/`refused` for a flushed chunk), the reason name, counts, the node count and a hash of the tree dump. `--tree out.json` writes the final tree.

```
scx-ops-replay [--tree out.json] [--size WxH] [--hit x,y] [--font file] script.bin...
```

`--hit x,y` adds `"hit":{"key":..,"id":..}` to every line: the node at that point after the record, laid out at `--size` (null when none). It shows which id a recycled slot gives.

A script is a sequence of records: `u32 kind, u32 wordCount, u32 stringBytes`, then `wordCount` u32 words (the whole buffer including its 5-word header, so a script can lie about magic, version and cursors), then the string bytes padded to 4. Kind 0 loads the record into the op buffer and applies it; kind 1 loads it and flushes it as a chunk. `tools/e2e/ops.ts` writes them.

The headless flags (`--snap`, `--tree`, `--scene`, `--size`, `--scale`, `--list-scenes`) are in `engine/scx/README.md`; `--at`, `--script` and `--trace` arrive in M4.

## scx-ops-fuzz

The decoder fuzzer (Phase 2 M1, D-61). The failure list it was written against is the header comment of `tools/e2e/fuzz.test.ts`; the test runs the real executable natively and the WebAssembly build under Bun.

```
scx-ops-fuzz --seed N --batches N [--report file.json|-] [--layout-every N] [--repro-dir DIR] [--self-test-crash BATCH] [--font file]
```

- Three generators (`fuzz_gen.cc`, `fuzz_mutate.cc`): random words; well-framed ops with random arguments; a model writer's valid batch (the model is the tree itself) with a few words changed, chunks, lying headers and bad UTF-8 included. Every 2,500th batch is a chunk flood (`fuzz_flood.cc`): chunks go in until the pending words are just under the limit (then a COMMIT runs them) or past it (`pending_chunk_limit`). Every fourth batch also feeds `EventBuffer::drain` random words.
- The random numbers are our own SplitMix64 (`fuzz_rng.h`), no `std::` distribution, and every batch's stream comes from `mix(seed, batch)`, so a run is a pure function of the seed and gives the same final hash on every machine.
- After every applied batch `Tree::check_invariants()` must pass; after every batch that was not applied the tree hash (`fuzz_hash.cc`) must equal the one before. Every `--layout-every` batches (1,000) the tree is laid out and painted to a `Scene` with no GPU, with the damage checking mode on (`SCX_DAMAGE_CHECK=0` turns it off). A tree that grows past 4,096 slots or a frame number past 2^31 (a random COMMIT that applied) is replaced by a fresh one and counted in `restarts`.
- The report (`--report -` writes it to stdout, which is how the WebAssembly build is read) counts every reason and opcode reached, the applied share, the chunk and drain counts, the checks done, the peak tree size and `finalHash` (no layout, the same everywhere) and `layoutHash` (with rects).
- A failure prints `scx-ops-fuzz: failure: ... (seed S, batch B)` and exits 1. With `--repro-dir` it writes `fuzz-S-B.bin` (the batch as an `scx-ops-replay` script, run from an empty tree), `fuzz-S-B.tree.json` (the tree before it) and `fuzz-S-B.json` (the command: `--seed S --batches B+1` reaches it again). `--self-test-crash B` plants a failure at batch B to prove this. Exit 2 is a bad command line.
- Memory: the batch segments, the id lists and the scratch buffer keep their capacity from batch to batch, so the hot loop allocates nothing once the largest batch has been seen; the engine's own per-batch allocations (rejection text, tree copy on write) remain (D-58 F).
- Build for WebAssembly: `bun run configure wasm-release && bun run build wasm-release`, then `bun build/wasm-release/bin/scx-ops-fuzz.js --seed 1 --batches 100000 --report -`. `SCX_FUZZ_TARGET=native|wasm|both`, `SCX_FUZZ_BATCHES` and `SCX_FUZZ_SEED` steer `tools/e2e/fuzz.test.ts`; `SCX_FUZZ_BATCHES=1000000` is the local million-batch run.

## scx-layout-fuzz

Edits random trees straight on Yoga, lays them out after each edit, and compares the end with a fresh tree of the same styles, bit for bit (D-67). It needs no app, so it also covers text that wraps, which `engine/tree` does not have yet. The ways an edited tree can differ are rows E1 to E13 in [tools/build/README.md](../../tools/build/README.md); `tools/e2e/layout-fuzz.test.ts` runs it.

```
scx-layout-fuzz --seed N --cases N [--first N] [--text fixed|wrap|mixed] [--relink 0|1] [--deep 0|1]
```

- `--text`: texts of one size, marked so for Yoga (`YGNodeSetHasFixedMeasure`), as scx's with `text_wrap: none` are; texts whose height depends on the width, as scx's are by default; or both in one tree, with edits that turn one kind into the other.
- `--relink 1` links the children of each edited node again, as `engine/tree` does, and resizes the window at the end. `--deep 1` nests boxes until Yoga visits a node more often than it keeps visits.
- A case depends on the seed, the modes and its number alone. A failure prints the command that repeats it and exits 1. Exit 2 is a bad command line.
- The report has the number of cases that differ, the most visits a node kept, and a hash of every fresh layout, which stays the same when a change of Yoga leaves new trees alone.
- A long run: `--cases 1000000` with the release build, about 30 seconds a mode on one core.
