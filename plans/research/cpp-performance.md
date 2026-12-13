# C++ performance practice for scx

Date: 2026-12-13. Research only. No code was changed.

How to read this. Tags after a source: **[read]** means I opened the page and read the part I cite. **[snippet]** means I saw only a search result or an index page. **[not verified]** means the claim is from memory or inference. Where a number comes from scx, the source is `docs/decisions.md` (D-nn), `plans/spike-report.md` or a README in this repo.

## 0. The short version

scx is already past the point where C++ micro-tuning pays. The stress scene `work` is 0.45 to 0.53 ms on Windows and 0.34 to 0.44 ms on the Mac at p50 (D-50). Every large win so far came from doing less work, not from faster instructions: caching shaped text (31 ms to 1.1 ms, D-48), culling subtrees (to about 0.5 ms, D-50), mapped uploads (about 72 MB less on the Mac, D-54), and GPU-first startup (163 ms to 137 ms, D-49). That matches the advice from Jeff Dean and Sanjay Ghemawat: algorithmic and structural changes first, then memory layout, then allocations ([Performance Hints](https://abseil.io/fast/hints.html) [read]).

What is left that a user can feel:

1. **Mac startup margin.** The two small apps pass 150 ms by about 5 ms (142.0 and 144.2 ms, D-55). Time before `main` is 34.5 ms with V8 and 9.3 ms with JSC (spike report 4.1).
2. **First layout on stress-daw.** About 47 ms of shaping and layout (D-51). It is hidden behind the GPU wait on Windows, but still exposed on the Mac (215.5 ms against 142 ms for a small app).
3. **Phase 1 criterion 4.** A 5,000-node tree must paint in under 2 ms p95. That is the one place where per-node cost in paint could start to matter.

Everything else in this file is either a cheap, safe cleanup or a "do not do this" with the reason.

## 1. Principles that hold

### 1.1 Measure first, and say what the profile is flat on

- Dean and Ghemawat give the working order: estimate with a cost table (L1 0.5 ns, branch mispredict 5 ns, mutex 15 ns, main memory 50 ns), measure, then change. They also say a flat profile is what you get when nobody thought about performance early, and that a 12% gain is not marginal ([Performance Hints](https://abseil.io/fast/hints.html) [read]).
- Knuth's full quote is about the critical 3%, not a ban on thinking. Casey Muratori's 2026 talk traces where the phrase came from ([The Root of the Root of All Evil](https://www.computerenhance.com/p/theroot) [read: intro only]). I did not read the talk, so I draw no conclusion from it.
- Bakhvalov's book is the working manual for top-down microarchitecture analysis, and the 2nd edition is out ([perf-book](https://github.com/dendibakh/perf-book) [read: repo page]). Agner Fog's manuals and instruction tables are the reference for what an instruction costs on a given core ([agner.org/optimize](https://www.agner.org/optimize/) [read: landing page]).
- Jane Street says its approach is "a disciplined approach to measurement, a focus on determinism and tail-events, and a good dose of mechanical sympathy" ([Performance engineering at Jane Street](https://www.janestreet.com/performance-engineering/) [read]). Their `agent_skills` repository is a Socratic tutoring skill, not a performance guide ([GitHub](https://github.com/janestreet/agent_skills/tree/master) [snippet]). I found nothing in it for this task.
- Microbenchmarks mislead. Abseil has two tips on it ([TotW 39](https://abseil.io/fast/39) [read: title], [TotW 75](https://abseil.io/fast/75) [read: title]). Lemire shows that a processor learns the branch pattern of a repeated benchmark input and makes the code look faster than it is ([Benchmarking is hard](https://lemire.me/blog/2019/10/16/benchmarking-is-hard-processors-learn-to-predict-branches/) [snippet]).

### 1.2 Memory layout and cache

- Drepper's paper is still the standard text on cache lines, prefetching and TLB cost ([LWN part 1](https://lwn.net/Articles/250967/) [read: part 1], [PDF](https://people.freebsd.org/~lstewart/articles/cpumemory.pdf) [not fetched: binary]).
- Data-oriented design: Mike Acton's talk ([CppCon 2014](https://www.youtube.com/watch?v=rX0ItVEVjHc) [snippet]), Andrew Kelley's practical guide ([Handmade Seattle](https://vimeo.com/649009599) [snippet]), and Richard Fabian's book ([online](https://www.dataorienteddesign.com/dodbook/) [snippet]). Pikus ([book repo](https://github.com/PacktPublishing/The-Art-of-Writing-Efficient-Programs) [snippet]) and Guntheroth ([O'Reilly](https://www.oreilly.com/library/view/optimized-c/9781491922057/) [snippet]) cover the C++ side. I did not read these books.
- Dean and Ghemawat list the same moves: compact data, indices instead of pointers, arrays instead of maps, bit vectors instead of sets, arenas, inlined storage ([Performance Hints](https://abseil.io/fast/hints.html) [read: headings and the allocation section]).
- A current example: Yuku keeps a whole AST in one array, children as `u32` indices, strings as offsets, one arena. The author reports about 2x Oxc's parse speed ([The Design of Yuku](https://www.arshad.fyi/posts/yuku-parser.html) [read]). That is the author's own claim, on a parser. scx's tree already uses slot indices and generations (D-34), so it is half-way there.
- AoS against SoA: the loud claim only holds when a loop touches one field of many elements. I could not find the specific June 2026 post you bookmarked [not verified]. Casey's own "clean code" post measures a polymorphic area calculation at about 35 cycles per shape ([post](https://www.computerenhance.com/p/clean-code-horrible-performance) [read: partial]).
- `std::hive` (C++26, [P0447R28](https://www.open-std.org/jtc1/sc22/wg21/docs/papers/2024/p0447r28.html) [snippet]) gives stable pointers with block storage and a skipfield ([Dargo's summary](https://www.sandordargo.com/blog/2026/09/02/cpp26-hive) [read]). scx's `slots_` already gives stable ids with a generation, and nothing holds raw `Node*` across batches. It would add nothing here.

### 1.3 Allocation

- Dean and Ghemawat: allocation costs allocator time, initialization, and a larger cache footprint because each allocation tends to land on a new cache line ([Performance Hints](https://abseil.io/fast/hints.html) [read]). Their fixes: reserve, reuse temporaries, avoid copies, share a static empty value.
- Carmack argues that a large virtual stack makes `alloca` and stack-only allocation cheap and cache-friendly ([X, 2026-10-23](https://x.com/ID_AA_Carmack/status/2113704269274636568) [snippet], [summary](https://daily.dev/posts/carmack-wants-alloca-rehabilitated-and-sebastian-aaltonen-is-nodding-tyqpiwavo) [read]). I only read the secondary summary. On Windows the default stack is 1 MB and V8 and Dawn callbacks run on it, so I would not use `alloca` in scx. A per-frame arena gives the same benefit with no stack risk.
- Allocators: [mimalloc](https://github.com/microsoft/mimalloc) [read] supports dynamic override on Windows. From memory, the `/MD` override uses a redirect DLL that loads at start [not verified]. That works against startup, so it needs a measurement before any adoption.

### 1.4 Branches

- A mispredict costs about 5 ns, roughly ten L1 hits (Dean's table above). Lemire's posts show mispredicts multiply run time in tight loops and that predictors adapt to repeated benchmark data ([post](https://lemire.me/blog/2019/10/15/mispredicted-branches-can-multiply-your-running-times/) [snippet]).
- `[[likely]]` and `__builtin_expect` are hints, and profile-guided optimization replaces them with real data. I did not find a source that measures their effect on a UI workload [not verified].

### 1.5 SIMD

- Hashimoto: SIMD pays only when you process hundreds of bytes or more regularly, auto-vectorization is unreliable, and when it matters you want vectorization explicit and stable. "If you're doing these for loops across data that is only ever a handful or dozens of bytes, it's not worth it" ([Everyone Should Know SIMD](https://mitchellh.com/writing/everyone-should-know-simd) [read]).
- simdjson shows the ceiling: gigabytes per second of JSON parsing ([paper](https://arxiv.org/abs/1902.08318) [read: abstract]).
- Portable options: [Highway](https://github.com/google/highway) (runtime dispatch, NEON and AVX) [read: landing page]. `std::simd` is C++26. I did not verify that MSVC or Apple clang ship it yet [not verified].
- MSVC does not support inline assembly on x64 or ARM ([Microsoft Learn](https://learn.microsoft.com/en-us/cpp/assembler/inline/inline-assembler?view=msvc-170) [read]). That alone rules out inline asm for scx.
- Lemire warns that the `x86-64-v3` level does not match real hardware (no `pclmulqdq` or AES in v3), and that v4 is tied to early AVX-512 chips ([post, 2026-12-09](https://lemire.me/blog/2026/12/09/the-x86-64-levels-do-not-match-the-hardware/) [read]). The lesson: do not raise the baseline, dispatch at run time for the kernels that need it.

### 1.6 Concurrency

- Dean and Ghemawat cover parallelism, lock amortization, sharding, false sharing and context switches. "Consider lock-free approaches" is the last item in that section ([Performance Hints](https://abseil.io/fast/hints.html) [read: headings]).
- Optiver's David Gross (CppCon 2024) and Carl Cook (CppCon 2017) are the trading-side references ([keynote page](https://cppcon.org/2024-keynote-david-gross/) [snippet], [Cook slides](https://github.com/CppCon/CppCon2017/blob/master/Presentations/When%20a%20Microsecond%20Is%20an%20Eternity/When%20a%20Microsecond%20Is%20an%20Eternity%20-%20Carl%20Cook%20-%20CppCon%202017.pdf) [snippet]). I could not read either talk's content. Their setting (a fixed hot path, tail latency in microseconds, no GC, pinned cores) is not a UI that must start in 140 ms and idle at zero CPU. Take the discipline (measure tails, warm the path, control allocation) and not the tricks.

### 1.7 Compile and link flags

- scx today, from the compile database: Windows Release is `/O2 /Ob2 /DNDEBUG`, `/MD`, no `/GL`, no `/arch` (`build/win-release/compile_commands.json`, read). MSVC defaults to SSE2 when `/arch` is absent ([/arch](https://learn.microsoft.com/en-us/cpp/build/reference/arch-x64?view=msvc-170) [read]). I did not read the Mac compile database (Mac not reachable from this checkout); CMake's Apple clang default for Release is `-O3` [not verified].
- ThinLTO is the scalable, incremental LTO ([Clang docs](https://clang.llvm.org/docs/ThinLTO.html) [read]). MSVC's equivalent is `/GL` with `/LTCG` ([/GL](https://learn.microsoft.com/en-us/cpp/build/reference/gl-whole-program-optimization?view=msvc-170) [read: title only]). MSVC PGO is documented ([page](https://learn.microsoft.com/en-us/cpp/build/profile-guided-optimizations?view=msvc-170) [snippet: the page needed sign-in]).
- BOLT is documented for x86-64 and AArch64 ELF binaries ([LLVM BOLT](https://github.com/llvm/llvm-project/tree/main/bolt) [read]). scx ships PE and Mach-O. Skip it.
- Floating point: MSVC `/fp:precise` is the default, and `/fp:fast` turns on contraction (FMA), which changes results bit for bit ([/fp](https://learn.microsoft.com/en-us/cpp/build/reference/fp-specify-floating-point-behavior?view=msvc-170) [read]). Clang's default is `-ffp-contract=on`, which fuses inside one expression ([Clang user manual](https://clang.llvm.org/docs/UsersManual.html) [read]). On arm64 that emits FMA. On x64 with SSE2 it does not. Phase 1 wants the same tree dump on both OSes (P7) and byte-identical PNGs on one machine. That makes this the flag that matters most for scx, for correctness more than speed (see 3.8).

### 1.8 Startup and linking

- Apple's dyld talk (WWDC 2017) covers closures, the shared cache and why the number of dylibs and fixups drives launch time ([WWDC17 session](https://nonstrict.eu/wwdcindex/wwdc2017/413/) [snippet]). A 2026 explainer covers the shared cache today ([post](https://danielcosenza.com/posts/mac-dyld-shared-cache/) [snippet]).
- Windows has `/DELAYLOAD` to defer a DLL until its first call ([Microsoft Learn](https://learn.microsoft.com/en-us/cpp/build/reference/linker-support-for-delay-loaded-dlls?view=msvc-170) [snippet]).
- scx's own measurements say where startup goes. Windows: about 110 ms is the driver loading inside `D3D11CreateDevice`, and a bare 40-line program shows the same (`engine/gpu/README.md`). Mac: about 32 ms before `main`, 58 to 67 ms in Cocoa window creation, 33 ms unmarked (D-55). The Windows number is outside our code. The Mac numbers are the ones C++ and link choices can move.

## 2. Tooling for scx on both OSes

**What already exists and is good.** E2E first: `perf.json` with p50/p95/p99 over 2,000 frames after 300 warm-up, the startup trace (`SCX_TRACE_STARTUP=1`, `bun run bench:startup`), the external harness in `tools/bench` (PresentMon, working set, 20 launches), and `acquireAll` for the Mac stall. That matches your rule (E2E, repeatable artifact). Keep it as the judge.

**Sampling profilers, to find the cause inside a number.**

| Need | Windows | macOS |
| --- | --- | --- |
| First answer, any code | [Superluminal](https://superluminal.eu/) (14-day trial, paid after) [read] | [Instruments](https://developer.apple.com/documentation/xcode/improving-your-app-s-performance) Time Profiler and the App Launch template [snippet] |
| Frame zones in our code | [Tracy](https://github.com/wolfpld/tracy) (nanosecond, hybrid frame and sampling) [read] | same |
| Hardware counters (cache and branch misses) | [AMD uProf](https://www.amd.com/en/developer/uprof.html) on the Ryzen 9900X [snippet], [VTune](https://www.intel.com/content/www/us/en/developer/tools/oneapi/vtune-profiler.html) with fewer features on AMD [not verified] | Instruments CPU Counters |
| Startup and image loads | Windows Performance Recorder and Analyzer (ETW) | Instruments App Launch, `dyld_info -fixups` [not verified] |

`perf` in WSL is not useful for this: WSL cannot profile a native Windows process, and it generally has no hardware counters [not verified]. Use ETW tools instead.

**Microbenchmarks.** Your rule is E2E only, and unit tests after the fact are out. So: no committed microbenchmark suite. If a profile isolates one kernel (say, shaping a label), use a throwaway [nanobench](https://github.com/martinus/nanobench) file (header-only, reports median and noise) [read], delete it after the decision, and still confirm in the E2E number. Google Benchmark's advantage is hardware counter output ([TotW 53](https://abseil.io/fast/53) [snippet]), which VTune and uProf also give.

**Keeping results honest.** These are in the repo's own harness already, and I list them so each change report states them:
- Fresh process for every sample. Startup and first-layout numbers come from cold code and cold caches.
- Report p50, p95, p99 and the max. The limits are tail limits (D-19).
- Interleave A and B runs (A B A B), do not run all A then all B. Mac startup noise is about 10 ms (D-47), so a 2 ms win needs 50 or more paired runs.
- Record machine, power plan, load, commit, and compile flags.
- Reject a win that comes from drawing less (failure 24 in the stress-daw README already does this).

## 3. Ranked opportunities in scx

Order is by expected value to the user (gate margin, then felt latency, then headroom), not by cleverness. Every gain below is my estimate from reading the code unless a measurement is cited. None is measured.

### 3.1 Profile the first layout (47 ms), then remove the obvious waste

- **Where:** `engine/tree/src/layout.cc` (`measure_text`, `Impl::measure`), `engine/text/src/font_engine.cc` (`shape_line`, `shape_buffer`, `set_size`, `line_for`), `engine/text/src/text_cache.cc` (`insert`).
- **Now:** for about 20,000 labels that is roughly 2.4 µs each, so the engine is not slow per label. The code does several avoidable things per new label:
  - `shape_buffer` creates and destroys an `hb_buffer_t` every call, though HarfBuzz has `hb_buffer_clear_contents` for reuse ([hb-buffer](https://harfbuzz.github.io/harfbuzz-hb-buffer.html) [read: the function exists]).
  - `set_size` calls `FT_Set_Char_Size` and `hb_font_set_scale` on every shape and again in `fill_quads`, even when the face and size did not change since the last call. FreeType documents that these calls change the active size object ([FreeType sizing](https://freetype.org/freetype2/docs/reference/ft2-sizing_and_scaling.html) [read]). Whether the repeat is costly is not measured.
  - `Impl::measure` builds the text content string with `text_content()` on every Yoga measure call, then compares it to the cached copy.
  - `TextCache::insert` makes one list node, two index entries, a key string and two vectors per line: about five or six allocations.
- **Technique:** skip `set_size` when the face and units are unchanged. Reuse one `hb_buffer_t`. Compare a text version counter in `measure`, not the string. Reserve glyph vectors from the buffer's length.
- **Expected gain:** I guess 10 to 30% of the 47 ms from the single-thread fixes. It is a guess, so profile first.
- **Where it pays:** Windows stress-daw is 151.9 ms, so at most about 16 ms is exposed above the 136 ms small-app time. The Mac is 215.5 ms against 142.0 ms, so up to about 70 ms is exposed. The 150 ms gate covers small apps only (D-55), so this does not move the gate. It moves the number users see for a big document.
- **Further step, needs your approval:** pre-shape distinct labels on worker threads before Yoga runs, then insert on the main thread. Shaping is pure data per label. HarfBuzz and FreeType objects are mutated by `set_size`, so each thread would need its own `hb_font` and FreeType size state, and I did not verify their thread rules [not verified]. D-23 says one thread, so this is a decision, not a quiet change. The Mac alternative is to run JS and first layout on a worker while the main thread creates the window (D-55 says these run serially on the main thread today).
- **Risk:** low for the single-thread fixes, medium for threads.
- **Measure:** `SCX_TRACE_STARTUP=1` on stress-daw, 20 fresh launches per side, plus a Superluminal or Instruments capture of the first layout.

### 3.2 Mac time before `main` and the unmarked 33 ms

- **Where:** link settings and static initializers in the V8 and Dawn static libraries; `engine/platform-mac`; the 33 ms gap (D-55).
- **Now:** before `main` is 34.5 ms with V8 and 9.3 ms with JSC (spike 4.1). A 25 ms difference from linking one engine is large for a static link. Likely causes, none verified: pointer fixups in a big `__DATA`, static initializers, and page faults on a 44 MB binary.
- **Technique, in order:** (1) capture an Instruments App Launch trace and run `dyld_info` for fixup counts. (2) If initializers or fixups dominate, try ld64 options for dead stripping and an order file for startup pages. (3) Last resort: load V8 as a dylib on a worker thread while Cocoa creates the window, which moves its cost off the critical path. That needs a different V8 build than the monolith (D-28), so it is expensive.
- **Expected gain:** up to about 25 ms, which would turn a 5 ms margin into 30 ms. This is the largest gate-relevant lever I found.
- **Risk:** (1) and (2) low. (3) high.
- **Measure:** the existing Mac startup bench, 20 paired launches. Add startup marks for the unmarked 33 ms first, as Phase 1 M1 already plans (D-57).

### 3.3 Incremental layout write-back

- **Where:** `Layout::Impl::write_back` and `sync_children` in `layout.cc`.
- **Now:** when any node is dirty, `write_back` walks the whole tree (32,000 nodes on stress-daw) and sets each rect. `sync_children` removes and reinserts all Yoga children of every dirty target, so one dirty row in a 10,000-row list costs 10,000 removes and inserts. Yoga itself is incremental, so the walk and the child reset are the non-incremental parts.
- **Technique:** use Yoga's has-new-layout flag to recurse only where layout changed. Resync children only for nodes whose child list changed, not every dirty node.
- **Expected gain:** none on today's scenes: steady frames skip layout because meters and the playhead are paint-only. It matters at Phase 3 (text input, list edits) in a large tree. Order of magnitude: a walk over 32,000 nodes with several pointer hops each is plausibly 0.3 to 1 ms, which would be most of the frame budget. No one has measured it.
- **Risk:** medium. The paint bounds cache depends on `set_rect` clearing it (`tree.cc`), so skipped nodes must stay correct.
- **Measure:** add one E2E scene, "change one label in the 32,000-node tree", and read layout time. Do this before the fix.

### 3.4 Op apply: undo log instead of whole-Node copies

- **Where:** `Tree::save` in `tree.cc` (called by `edit`, which every setter calls).
- **Now:** the first touch of a node in a batch copies the whole `Node` into a new heap object, so a rollback can restore it exactly. A `Node` holds a 42-word prop array, a bitset, three vectors, a string, bindings and the bounds cache with its own vector. My estimate is 400 to 450 bytes plus the copies of the non-empty vectors [not verified: print `sizeof(Node)`]. Measured: 10,000 ops apply in 0.46 to 0.81 ms (spike 4.6), which is 50 to 80 ns per op. So today's cost is fine.
- **Technique:** for prop sets, log (node, prop, old bits, old set-bit) and undo in reverse. Keep full copies for structural ops (insert, remove, destroy).
- **Expected gain:** perhaps 2x on prop-heavy batches, so at most a few tenths of a millisecond on a 10,000-op batch. The limit has 2x margin already (D-19: 1.5 ms).
- **Risk:** medium. This is the atomicity guarantee (failure 30 in `decoder.cc`), and its test is the tree dump equality E2E.
- **Verdict:** do it only if apply shows up in a profile on a real app. Not before.

### 3.5 Instance packing in Phase 1 M2

- **Where:** `engine/gpu/src/renderer.cc` (`pack_rects`, `pack_glyphs`) and `gpu::RectInstance` / `GlyphInstance` in `renderer.h`.
- **Now:** each instance is 12 floats (48 bytes). `RectInstance` carries 3 unused floats. `Color` is four floats. The CPU packs into a reused `std::vector<float>` and then copies that into the GPU buffer, so each instance is written twice.
- **Technique for the new single instance format:** colors as 4 unorm8 bytes, radius as half floats or packed per-corner, flags in one word, a `static_assert` on `sizeof`, and pack straight into the mapped slot (D-54) in sequential order. The Aaltonen thread on persistently mapped buffers is the design reference for this ([X, 2022](https://x.com/SebAaltonen/status/1569605969008525313) [snippet]; I could not find the October 2026 late-latch post [not verified]).
- **Expected gain:** at about 700 instances per frame this saves microseconds. Do it because M2 grows the struct (border, gradient, clip, opacity) and a fat struct will cost on a 5,000-node scene, not because it is slow today.
- **Risk:** low. WGSL and C++ layouts must agree (M2's failure list has it).
- **Measure:** the M2 paint-lab and the 5,000-node scene `work` p95.

### 3.6 Paint per-node cost for the 5,000-node criterion

- **Where:** `Painter::paint_node`, `value()`, `bounds_of` in `paint.cc`.
- **Now:** each node costs a slot lookup and a `Node` pointer hop (nodes are separate heap objects), bitset tests, a scan of `bindings` for translate, and a vector push for each draw. At 5,000 visible nodes I estimate 0.1 to 0.3 µs each, which is 0.5 to 1.5 ms, near the 2 ms limit [not verified]. Today's scene visits 702 nodes, so the risk has not shown.
- **Technique, only if M5 misses:** (1) reuse the `Scene` vectors between frames (`clear()` keeps capacity) instead of building a new `Scene` per `paint()` call. (2) Cache each node's paint-relevant fields next to its bounds. (3) The big step is Rune's retained paint, which copies the last output of an unchanged subtree ([text-cache research](text-cache-culling.md) section 2). gpui-fast reports 0.19 ms against 3.31 ms for 60 still views with retention ([README](https://github.com/longbridge/gpui-fast) [read]). That is a large design change.
- **Expected gain:** (1) a few percent of `work`. (3) large, but only for scenes where most nodes are unchanged and visible.
- **Risk:** (1) low. (3) high.
- **Measure:** the Phase 1 M5 5,000-node `work` p95 on both machines. Do nothing before that number exists.

### 3.7 Cheap, safe cleanups

- **ASCII fast path in `valid_utf8`** (`decoder.cc`). It checks byte by byte through `sequence_length` and `valid_sequence`, with a `subspan` per character. Check 8 bytes at a time for the high bit and fall back only on a hit. The first stress batch validates about 20,000 strings, so the cost is probably well under 1 ms. Zero risk, covered by the existing bad-UTF-8 E2E.
- **Text cache hit path** (`text_cache.cc`, `FontEngine::cached`). Each visible label costs an id lookup in a hash map and a list splice every frame. Fine at 100 labels. At thousands it adds up. Store a slot index and generation in `TextRef` and stamp last-used with the frame number instead of splicing a list.
- **Glyph map** (`std::map<GlyphKey, CachedGlyph>`). A per-size array indexed by glyph id removes the tree walk without a new dependency. Gain is small, because quads are built only for visible lines and then cached.
- **Hash tables in general.** Swiss tables ([design notes](https://abseil.io/about/design/swisstables) [read]) beat `std::unordered_map` in lookups. I did not read benchmarks for `boost::unordered_flat_map` or `ankerl::unordered_dense` [not verified]. scx has no hash map on a measured hot path, so adding a dependency is not justified.
- **Memory of `Node`.** A `PropStore` holds 168 bytes of prop words per node whether or not they are set. At 32,000 nodes that is about 5 MB of the roughly 65 MB scx-owned memory on the Mac (D-53). A sparse store would save perhaps 3 MB. The Mac passes its memory limit with 50 MB of margin (D-54), so this is not needed.

### 3.8 Build flags

| Change | Platform | Expected effect | Verdict |
| --- | --- | --- | --- |
| `-ffp-contract=off` for scx and Yoga | Mac | None on speed. Removes FMA differences from Windows (SSE2, no FMA) for layout and paint math. | **Do it**, for P7 and golden stability. Verify with the cross-OS tree dump. |
| `/GL` + `/LTCG` and ThinLTO | both | Cross-module inlining across `scx-tree`, `scx-text`, `scx-gpu`. Third-party libraries are prebuilt, so they gain nothing. I expect low single digits on `work` and nothing on startup. | A/B once, keep only if p95 `work` or first layout drops by more than the noise. Costs link time and CI time. |
| `/Ox`, `-O3` instead of `/O2` | both | `/O2` is already the speed preset ([/O2](https://learn.microsoft.com/en-us/cpp/build/reference/o1-o2-minimize-size-maximize-speed?view=msvc-170) [read]). | Skip. |
| `/arch:AVX2` baseline, x86-64-v3 | Windows | Lets the compiler use AVX2 and FMA everywhere. Breaks CPUs without AVX2. Introduces FMA contraction. No hot loop wants it. | Skip. If a kernel ever needs it, dispatch at run time (Highway). |
| Apple `-mcpu=` | Mac | Apple clang already targets Apple Silicon by default [not verified]. | Skip. |
| PGO | both | Helps branchy code with a stable hot path. scx's hot path is 0.5 ms and startup is driver-bound. | Defer until a frame or load path exceeds budget. |
| BOLT | both | ELF only. | Not applicable. |
| `-fno-plt` | n/a | PLT is an ELF concept and does not apply to PE or Mach-O [not verified]. | Skip. |
| mimalloc override | both | Unknown. On Windows `/MD` it may add a DLL at startup [not verified]. | Measure allocation counts first (see 3.1). Try only with a startup A/B. |

### 3.9 What I would not spend time on now

- **SIMD culling.** The 2 to 4x claim in your bookmark is for thousands of 3D bounding volumes ([bookmark post not found](https://bruop.github.io/frustum_culling/) [snippet: a related blog, not the post]). Our culling already skips whole subtrees, and the visible-node count is 702. A scan over 10,000 sibling `KidReach` entries is tens of microseconds. If it ever matters, sorted children plus a binary search removes the scan outright, which beats SIMD.
- **JS bridge.** JS time is 0.07 to 0.13 ms per frame on V8 (spike 4.1), and the bridge crosses once per frame because ops are batched (D-12). The `weak_ptr` lock in `HostBridge::bind` is per call and per frame, not per op.
- **Threading the render path** is Phase 4 (D-23).

## 4. What not to do, and why

1. **No inline assembly.** MSVC x64 and ARM do not support it ([Microsoft](https://learn.microsoft.com/en-us/cpp/assembler/inline/inline-assembler?view=msvc-170) [read]). Use intrinsics or Highway, with a scalar reference.
2. **No `-Ofast`, `-ffast-math` or `/fp:fast` in layout, paint or text.** Fast-math enables reassociation, no-NaN and no-infinity assumptions and contraction ([Clang manual](https://clang.llvm.org/docs/UsersManual.html) [read]). The decoder's own `isfinite` checks (`decoder.cc`) rely on NaN behaving, and the golden PNGs rely on repeatable math.
3. **No lock-free structures before a profile shows a lock.** scx has one hot thread, and one atomic slot flag set in the GPU path (D-54). Dean and Ghemawat list lock-free last.
4. **No global allocator swap without numbers.** A different allocator does not touch the 107 MB of macOS driver memory or the V8 heap, and it may cost startup time.
5. **No SIMD on short strings or small arrays** (Hashimoto's own limit above). Labels are 5 to 30 bytes.
6. **No higher baseline ISA** (Lemire's levels post above).
7. **No ECS or hive rewrite of `Node`.** The tree already has stable indices, and apply plus layout fit their limits.
8. **No second text or glyph cache.** Rune keeps two and Zed one, but D-48's single cache already took paint from 31 ms to 1 ms.
9. **No huge pages.** On Windows they need a privilege most users lack, and on Apple Silicon the page size is already 16 KB [not verified, from memory].
10. **No microbenchmark-driven decisions.** A faster kernel inside a 0.5 ms frame is invisible. Check the E2E number.
11. **No per-frame caches that grow memory on the Mac.** The Mac limit is 150 MB above a bare Metal window and scx is 83 to 100 MB over (D-54).
12. **Do not read a speedup in `work` from culling more.** The stress-daw failure list already says so (failure 24).

The single biggest startup win seen anywhere in this project's data is not C++: Rune shows its first frame at 23 ms by drawing it on the CPU while the GPU loads (D-42 table, D-41). It was deferred on purpose (D-41, Phase 1 design section 4). If the user wants a number below 100 ms on Windows, that decision matters more than every item above.

## 5. Proposed coding guidelines (for the user to accept or reject)

These are proposals, not decisions. Each one is short and checkable. Where a lint can enforce it, I say how. None is in effect.

- **P-A. Say what the number is.** A performance change in a commit or decision states: before and after, p50 / p95 / p99 and max, N fresh-process runs, interleaved A and B, machine, flags. The artifact goes in `artifacts/`. Check: review, plus a field in `perf.json` for N and commit.
- **P-B. No inline assembly.** Intrinsics only inside one directory (for example `engine/simd/`), each with a scalar reference function and an E2E that compares both on the same input. Check: anti-slop-cpp rule banning `__asm`, `asm(`, `<immintrin.h>` and `<arm_neon.h>` outside that directory.
- **P-C. No fast-math.** No `-ffast-math`, `-Ofast`, `/fp:fast`, `-ffp-contract=fast`. Check: a lint step that greps `CMakeLists.txt`, `cmake/` and presets.
- **P-D. Size static asserts on GPU-facing and hot structs.** `static_assert(sizeof(RectInstance) == N)`, and a padding comment when a field is added. Check: an anti-slop-cpp rule for structs under `engine/gpu/include`. Also consider enabling `clang-analyzer-optin.performance.Padding` for those headers only (it is disabled globally in `.clang-tidy` today).
- **P-E. Hot-path container rule.** In files on a short allow-list (`paint.cc`, `decoder.cc`, `layout.cc`, `renderer.cc`, `frame_slots.cc`), `std::list`, `std::map`, `std::set`, `std::function` and `std::shared_ptr` need a `// PERF:` comment that says why. Check: anti-slop-cpp text rule, like the `SAFETY:` rule.
- **P-F. Per-frame allocation budget.** Per-frame code reuses its buffers (`clear()` and `reserve` from last frame). `perf.json` gains `allocs_per_frame`, counted by a replaced `operator new` in bench builds, and the steady-state E2E asserts it does not grow. Check: E2E.
- **P-G. No `[[likely]]`, `[[unlikely]]` or `__builtin_expect` without a profile link in a `// PERF:` comment.** Check: anti-slop-cpp.
- **P-H. Concurrency needs a decision.** A new thread, atomic or lock outside the GPU worker needs a D-nn entry (D-23 already says this for threads). No lock-free structure unless a profile shows the lock. Check: review, and a grep for `std::thread`, `std::atomic` and `std::mutex` against an allow-list.
- **P-I. Microbenchmarks are scratch files.** They are never committed and never the evidence for a decision. E2E numbers are.

## 6. Sources I could not reach or read

- Drepper's PDF (binary, not fetched by the tool). I read part 1 on LWN.
- The CppCon 2024 Optiver talk and Cook's 2017 slides (not read; only the pages and slides' links).
- Casey Muratori's 2026 talk body (intro only), Acton, Kelley, Fabian, Pikus, Guntheroth (links only).
- Raph Levien, Vello and Xilem: not searched or read.
- CppCon 2026 talks (the data-oriented parallel compiler talk and the memory tiering keynote): not found.
- Sebastian Aaltonen's October 2026 post on mouse late-latching: not found. I cite his 2022 thread on mapped buffers.
- Ben Dicken's AoS against SoA post (2026-06-15) and the SIMD frustum culling post by @ccallac7 (2026-07-30): not found.
- Ghostty "log once" (2026-07-17): not found. The nearest result was an October 2026 post by Hashimoto about IO throughput ([X](https://x.com/mitchellh/status/2117666380380274955) [snippet]).
- The Carmack post itself was a snippet. The alloca summary comes from daily.dev.
- `restrict` in C (2025-03-29 bookmark): not searched. In C++ the compilers offer `__restrict` as an extension [not verified].
- GPUI "about 1 ms per frame": the gpui-fast README gives 0.39 to 1.35 ms of main-thread CPU in its table, not a single 1 ms figure.
- MSVC PGO page body (sign-in wall), Apple's Instruments docs, `boost::unordered_flat_map` and ankerl benchmarks, xsimd, `std::simd` compiler support.
- Whether HarfBuzz and FreeType objects can be shared across threads for shaping: not verified.
- `sizeof(Node)`, the Mac compile flags, and every "expected gain" in section 3: not measured.
