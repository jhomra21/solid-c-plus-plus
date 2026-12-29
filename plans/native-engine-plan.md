# Native engine plan

Status: draft for review. Scope: the engine in this repository, then DAW adoption.
Settled decisions are in [docs/decisions.md](../docs/decisions.md). Where this plan and that file disagree, the decisions file wins.
Working name in this document: `scx` (C++ namespace and target prefix) and `@scx/*` (npm scope). The name is an open question.

## 1. Repository layout

Rune's crate split maps to one CMake target per directory. Apps link `scx` alone, as Rune apps depend on `rune` alone.

```text
CMakeLists.txt  CMakePresets.json  deps.lock.json
cmake/                 dependency pins, toolchains, signing helpers
engine/
  core/        scx-core      tokens, colors, geometry, Live values, tasks, clocks   (rune-core)
  motion/      scx-motion    springs, tweens, decay, presence                      (rune-motion)
  layout/      scx-layout    retained Yoga store keyed by node id                   (rune-taffy; in M2 it is `layout.h` inside scx-tree, split out when a second user needs it)
  gpu/         scx-gpu       Dawn device, pipelines, atlases, upload staging        (rune-gpu, rune-staging)
  text/        scx-text      HarfBuzz shaping, fonts, bidi, line breaking, glyphs   (rune-text)
  edit/        scx-edit      text editing, undo, IME composition model              (rune-edit)
  image/       scx-image     decode, mips, atlas                                    (rune-image)
  tree/        scx-tree      element tree, op decoder, commit, paint, hit-test, focus, a11y tree
  js/          scx-js        engine-agnostic JS interface (JSI style), op and event buffers
  js-v8/       scx-js-v8     the only target that includes V8 headers
  js-jsc/      scx-js-jsc    JavaScriptCore backend (spike, then kept building in CI)
  runtime/     scx-runtime   timers, fetch, WebSocket, crypto, storage for the desktop JS runtime
  platform/    scx-platform  interfaces: window, input, IME, clipboard, menus, dialogs
  platform-mac/ scx-mac      Cocoa implementation                                   (rune-mac)
  platform-win/ scx-win      Win32 implementation: windows, input, TSF IME, menus, dialogs
  headless/    scx-headless  offscreen target, PNG, tree dump, scripted input, virtual clock
  shell/       scx-shell     updater, crash reporting, deep links, devtools
  wasm/        scx-wasm      Emscripten entry, exports, WebGPU canvas host
  scx/         scx           umbrella target and `scx/scx.h`                        (rune)
  kit/         scx-kit       themable C++ components, later                         (rune-kit)
packages/
  solid/       @scx/solid    `@solidjs/universal` renderer, op writer, event dispatch
  primitives/  @scx/primitives  View, Text, Pressable, TextInput, ScrollView, VirtualList, Overlay
  tokens/      @scx/tokens   typed styles and design tokens, generated from one schema
  testing/     @scx/testing  headless driver, locators, artifact writer
  cli/         @scx/cli      `scx new`, `scx dev`, `scx bundle`                      (rune-cli)
schema/        props.json, ops.json: generate the C++ enums and the TS types
examples/      hello, stress-daw, text-lab, overlay, web-hello
tests/e2e/     scripts and golden artifacts
plans/
```

### Build system

- CMake 3.28+ with Ninja. Presets: `mac-debug`, `mac-release`, `mac-asan`, `win-debug`, `win-release`, `headless`, `wasm-release`, `spike-jsc`. macOS builds are arm64 only, macOS 26 or newer for now (D-32); Windows builds are x64 with MSVC.
- `deps.lock.json` records one version, URL and SHA-256 per dependency. `cmake/Deps.cmake` refuses a hash mismatch.
- **V8:** never built in the app build. A separate CI workflow builds `v8_monolith` (static, pointer compression on, no i18n at first) with GN for macOS `arm64` and Windows `x64` at one pinned tag, and publishes a tarball to this repository's GitHub Releases. The app build downloads it by hash. There is no startup snapshot (D-56).
- **Dawn:** pinned commit through `FetchContent` for native, with a prebuilt cache in CI. The WASM build uses Dawn's `emdawnwebgpu` port, so both builds compile against the same `webgpu.h`.
- **Yoga, HarfBuzz, FreeType, SheenBidi, libunibreak, stb/Wuffs image decoders:** `FetchContent` at pinned tags, built from source for both native and WASM.
- **AccessKit C, Sparkle 2, WinSparkle, Crashpad:** pinned prebuilt releases, verified by hash.
- TypeScript: Bun workspace, Oxlint, `tsc --noEmit`. `scx bundle` emits one script using `babel-preset-solid` with `generate: "universal"`.

### Public C++ API

The builder API mirrors Rune. It is used by `scx-kit`, examples and tests. It writes the same tree operations Solid writes, so the engine has one mutation path.

```cpp
#include <scx/scx.h>
using namespace scx;

struct State { bool on = false; };

El view(const State& s, Cx<State>&) {
  auto t = tok::theme(true);
  auto knob = el().key("knob").size(18, 18).radius(9).fill(t.knob)
                  .absolute(s.on ? 18 : 2, 2);
  auto sw = el().key("switch").role(Role::Switch).label("Lights").checked(s.on)
                .focusable().size(38, 22).radius(11)
                .fill(s.on ? tok::accent(0) : t.control_off)
                .motion(motion::snappy)
                .on_press([](State& s) { s.on = !s.on; })
                .child(knob);
  return col().w_full().h_full().center().gap(16).fill(t.bg)
      .child(text(s.on ? "Lights on" : "Lights off").font(type::title).color(t.text))
      .child(sw);
}

int main(int argc, char** argv) {
  return scx::run(AppSpec<State>{"Hello", {320, 200}, view}
                      .scene("on", [](State& s) { s.on = true; }), argc, argv);
}
```

A Solid app replaces `view` with a script: `scx::run(JsAppSpec{"Hello", {320, 200}, "app.js"}, argc, argv)`.

### Public TS API

```tsx
import { createSignal } from "solid-js";
import { render } from "@scx/solid";
import { View, Text, Pressable } from "@scx/primitives";
import { tok, motion } from "@scx/tokens";

function App() {
  const [on, setOn] = createSignal(false);
  return (
    <View style={{ flex: 1, center: true, gap: 16, fill: tok.bg }}>
      <Text style={{ font: tok.type.title, color: tok.text }}>
        {on() ? "Lights on" : "Lights off"}
      </Text>
      <Pressable key="switch" role="switch" label="Lights" checked={on()}
        onPress={() => setOn((v) => !v)}
        style={{ size: [38, 22], radius: 11,
                 fill: on() ? tok.accent : tok.controlOff, motion: motion.snappy }} />
    </View>
  );
}

render(() => <App />, { title: "Hello", size: [320, 200] });
```

Styles are typed objects checked against `schema/props.json`. There are no class names and no CSS strings.

## 2. Tree-change buffer protocol

### Model

- **JS allocates node ids** (u32, generation in the top 8 bits, free list). Creating a node needs no native call.
- **JS keeps a shadow tree** of `{id, parent, firstChild, nextSibling, isText}`. `@solidjs/universal` calls `getParentNode`, `getFirstChild` and `getNextSibling` constantly. These are answered from the shadow tree and never cross the bridge.
- **One thread first (D-23).** JS and the engine run on the main thread, like Rune's single-thread frame model today. A render thread follows in Phase 4. From Phase 0, painting reads only the engine's own tree, all changes arrive through the op buffer, and live slots and animations are sampled by the engine. Frame order: input events, JS handlers, Solid flush, microtask drain, apply batch, layout, animation step, paint, present. No locks are needed on the buffer.

### Buffers

All three are allocated and owned by C++. JS only holds views.

| Buffer | Direction | Content |
|---|---|---|
| Op buffer | JS to C++ | 32-bit words, little-endian, 256 KiB to start |
| String arena | JS to C++ | UTF-8 bytes written with `TextEncoder.encodeInto`, referenced as offset and length |
| Event buffer | C++ to JS | pointer, key, focus, scroll, layout-change records. One `dispatch()` call per frame |
| Live slots | either to C++ | `Float32Array` of high-frequency values (meters, playhead, scroll). No ops involved |

Header: `magic, protocolVersion, writeCursor, stringCursor, frameSeq`. A version mismatch fails at startup.

### Operations

Each op is one header word (`opcode:8 | wordCount:24`) followed by its arguments.

| Op | Arguments |
|---|---|
| `CREATE` | id, elementType |
| `CREATE_TEXT` | id, strOff, strLen |
| `DESTROY` | id (frees the subtree) |
| `INSERT` | parentId, childId, beforeId or 0 |
| `REMOVE` | parentId, childId |
| `SET_F32` / `SET_U32` / `SET_COLOR` | id, propId, value |
| `SET_STR` | id, propId, strOff, strLen |
| `SET_STYLE_BLOCK` | id, count, then `propId, value` pairs |
| `UNSET` | id, propId |
| `SET_TEXT` | id, strOff, strLen |
| `LISTEN` | id, eventMask |
| `BIND_LIVE` | id, propId, slot, scale, offset |
| `ANIMATE` | id, propId, target, motionTokenId |
| `COMMAND` | id, command (focus, blur, scrollTo, select), args |
| `COMMIT` | frameSeq |

`propId` and `elementType` values are generated from `schema/` for both languages. Repeated strings (font names, keys) go through an interned-string table so they are sent once.

C++ applies ops only up to the last `COMMIT`, so a half-written batch is never shown. When the buffer fills mid-batch, JS calls `flushChunk()`; C++ copies the ops into a pending batch without applying them, and applies the whole batch at the next `COMMIT`. That is the only write-side native call. The decoder validates every id, prop and length, and a bad op drops the batch without crashing.

### Wire details fixed in M2

The sections above left these open; `schema/ops.json` and `engine/tree/README.md` are the exact form.

- A string argument is two words, `offset, length`, in the arena of the buffer (or flushed chunk) the op is in. A flushed chunk takes its own strings with it, so offsets are per chunk and the arena restarts at 0 after a flush.
- `writeCursor` and `stringCursor` are absolute: `writeCursor` is the word index after the last op (5 for an empty buffer); the ops start at word 5.
- The window root is node id 1. A writer allocates ids from slot index 2. The index is 24 bits and the generation 8 bits; a destroyed slot's generation goes up by one, so an old id is stale, not unknown.
- `COMMIT` frame numbers must increase. A prop in a `group` (`width`/`width_percent`, `height`/`height_percent`) replaces the others in the group.
- A text element holds only text nodes (`CREATE_TEXT`); its content is their concatenation and it is a layout leaf.
- `LISTEN` and `BIND_LIVE` are stored; `ANIMATE` and `COMMAND` are validated and counted as ignored until Phase 4.

### One protocol, two memories

- **Desktop:** C++ wraps each allocation in a `v8::BackingStore` with a no-op deleter and exposes it as an `ArrayBuffer`. The JSC backend uses `JSObjectMakeArrayBufferWithBytesNoCopy`.
- **Browser:** the same buffers live in WASM linear memory. JS builds typed-array views over `HEAPU8.buffer` at pointers the module exports. Views are rebuilt when memory grows (checked by `byteLength === 0`).
- `@scx/solid` talks to a five-function `Host` object (`buffers()`, `flushChunk()`, `requestFrame()`, `read*`, `onDispatch`). The V8 host and the WASM host both implement it. Nothing else differs.

### Sync read API

Reads write results into a shared scratch `Float64Array`, so they return no objects. On V8 they are plain native functions: the Fast API variant was measured in Phase 2 M3, was less than 2x cheaper and was removed (D-61). In WASM they are direct exports.

```ts
measure(id): Rect            // layout rect, window coordinates
hitTest(x, y): NodeId
focused(): NodeId
selection(id): { start, end, direction }
scrollOffset(id): Point
caretRect(id): Rect
```

A read first applies pending committed ops and runs layout if it is dirty, so results are never stale.

## 3. Phases

Frame times are measured on an Apple Silicon Mac at 2x scale, 1440x900 points, 120 Hz, from a `--bench` run that writes `perf.json`, and on the Windows development machine at its native refresh rate. Each phase exits on both macOS and Windows. Sizes assume one focused engineer with agents and were written for macOS alone; building the Win32 layer alongside adds platform work to Phases 0, 3, 4 and 6 (an unmeasured estimate).

### Phase 0: De-risking spike (2 to 3 weeks)

**Goal:** prove the bridge and choose the JS engine with numbers.

**Deliverables:**
- Cocoa and Win32 windows, Dawn swapchain (Metal, and Direct3D 11 by default on Windows since D-41; D3D12 stays selectable), rounded-rect and glyph-atlas pipelines, Yoga layout. Text is Latin-only, shaped once.
- Op, event and live-slot buffers as specified above.
- `scx-js` interface with **both** `scx-js-v8` and `scx-js-jsc` (system JavaScriptCore) behind it.
- `@scx/solid` on Solid 2 with `@solidjs/universal`.
- `examples/stress-daw`: 30 tracks, each with a stereo meter updating every frame, a horizontally scrolling arrangement of 2,000 clips, and a scrolling clip list of 10,000 rows. Run in three variants: meters through Solid signals, meters through live slots, and the WASM build in Chrome.
- A stall test: JS blocks the main thread for one second while meters run. Record how long meters and the playhead freeze, as the baseline the Phase 4 render thread must remove.
- `plans/spike-report.md` with the tables.

**Exit criteria:**
- Signal-driven meters: total frame p50 under 4 ms, p95 under 6 ms, p99 under 8.3 ms. JS time p95 under 2 ms.
- Live-slot meters: zero JS time per frame while idle, frame p99 under 3 ms.
- Applying a 10,000-op batch: under 1.5 ms.
- Cold start to first frame: under 150 ms, median of 20 launches of the small apps, with no V8 snapshot (D-55, D-56).
- Resident memory with the stress scene open: under 150 MB.
- Chrome WASM: p95 under 8.3 ms at 120 Hz or under 16.6 ms at 60 Hz, same script, same tree dump.
- **Decision rule:** V8 stays if its p95 JS time is no more than 15% worse than JSC and it meets the startup and memory limits. If JSC wins on p99 frame time, startup and memory together, stop and ask the user. Record binary size and devtools quality for both either way.

### Phase 1: Core engine and headless (4 to 5 weeks)

**Goal:** a correct retained tree that renders without a window.

**Deliverables:** `scx-core`, `scx-tree`, `scx-layout`, `scx-gpu` (fills, borders, radii, shadows, gradients, clips, opacity, transforms, damage tracking), `scx-headless` with Rune's flags: `--snap out.png [--scene] [--size] [--scale] [--at]`, `--tree tree.json`, `--script s.json`, `--trace run.jsonl`, `--list-scenes`. C++ builder API. `examples/hello`.

**Exit criteria:** `hello --snap` is byte-identical across 10 runs on one machine and within a 0.5% pixel difference across CI machines. `--tree` output is stable and schema-validated. A scripted tap flips the switch and the knob moves 16 points. A 5,000-node static tree paints in under 2 ms p95. No leaks under ASan in the E2E suite.

### Phase 2: JS bridge, Solid packages, WASM (4 weeks)

**Goal:** the production path from Solid to pixels on desktop and web.

**Deliverables:** hardened decoder, schema code generation, reads (`measure`, `hitTest`), `scx-runtime` basics (timers, microtasks, `console`, `queueMicrotask`, `performance.now`), `@scx/solid`, `@scx/primitives` (`View`, `Text`, `Pressable`), `@scx/tokens`, `scx-wasm`, `scx dev` with reload on save.

**Exit criteria:** the same `hello.tsx` bundle yields the same tree dump on V8 and WASM, and PNGs within 0.5%. WASM payload under 3 MB compressed. Phase 0 performance numbers still hold. A fuzzed op stream (1 million random batches) never crashes the decoder.

### Phase 3: Text, editing and IME (6 to 8 weeks)

**Goal:** text that is good enough for a shipping app. This is the largest single risk in the engine.

**Tasks:**
- **Shaping and layout:** HarfBuzz, FreeType rasterization into an atlas, font fallback chain (CoreText for discovery only), SheenBidi, libunibreak, ellipsis, max lines, a shaped-run cache.
- **Selection:** hit-test to cluster, caret rects, word and line movement, drag selection, selection across `Text` nodes.
- **Editing (`scx-edit`):** single-line and multi-line `TextInput`, undo, clipboard, key bindings from the macOS standard set.
- **IME:** `NSTextInputClient` on the macOS content view, and Text Services Framework on Windows: marked text, candidate window position from `caretRect`, dead keys, emoji picker, dictation.

**Exit criteria:** a text-lab golden set (Latin, Arabic, Hebrew, Devanagari, CJK, emoji, mixed bidi) passes. Scripted IME sequences for Japanese and Pinyin produce the expected committed text and tree dump. Laying out 10,000 lines of cached text takes under 4 ms. Typing latency is one frame.

### Phase 4: Interaction (5 to 6 weeks)

**Tasks:**
- **Focus:** focus tree, Tab order, focus-visible, focus scopes and traps, roving focus.
- **Scrolling:** `ScrollView` with native momentum and rubber-banding from Cocoa scroll phases, scrollbars, nested scroll chaining, scroll anchoring.
- **`VirtualList`:** windowing in C++, JS renders only the visible range, variable row heights, linked panes that scroll together (timeline header and lanes).
- **Overlays:** a top layer per window, anchored positioning with flip and shift, dismiss on outside press and Escape, an Escape stack, and child `NSPanel` windows for menus that leave the window bounds.
- **Render thread (D-23):** move layout snapshots, animation sampling, live-slot reads, paint and present to a thread driven by the display refresh. The main thread keeps input, JS and applying batches, and hands each committed frame over as a command.
- **Animation:** `scx-motion` springs and tweens that run without JS, retargeting, presence (exit animations hold the node until done), layout transitions.
- **Pointer:** capture on press, drag, hover, cursors, drag and drop of files.

**Exit criteria:** scrolling a 100,000-row list holds p99 under 8.3 ms with at most 60 mounted rows. A popover E2E script passes placement checks at all four window edges. A spring runs for 2 seconds with zero JS calls in the trace. During a one-second JS stall, meters, the playhead, an animating spring and momentum scrolling keep p99 frame time under 8.3 ms. Keyboard-only E2E walks every control in `examples/overlay`.

### Phase 5: Accessibility, images, media, custom drawing (4 to 5 weeks)

**Tasks:**
- **Accessibility:** build AccessKit tree updates from roles, labels and states. Handle AccessKit actions (press, focus, set value, scroll). The tree dump includes the accessibility tree.
- **Images:** async decode off the main thread, mips, atlas for small images, textures for large ones, SVG icons.
- **Media:** video frames as external textures (IOSurface) behind an interface. Low priority for the DAW.
- **`Canvas` primitive:** C++ draw callbacks for waveforms, meters and piano roll, fed by typed buffers. JS never draws per sample.

**Exit criteria:** VoiceOver reads the hello switch as "Lights, switch, on". An accessibility tree golden matches for each example. A 1,000-image grid scrolls at p99 under 8.3 ms. A 10-minute stereo waveform redraws in under 1 ms on zoom.

### Phase 6: Desktop shell (5 to 6 weeks)

See section 5. **Exit criteria:** a signed, notarized DMG installs on a clean Mac, launches in under 400 ms cold, updates itself from version N to N+1 through Sparkle in an automated test (and through WinSparkle on Windows from a signed installer), uploads a symbolicated crash from a forced crash, opens a `scx-example://` link while running and while closed, and attaches Chrome DevTools with working breakpoints and source maps.

### Phase 7: Kit and DAW adoption (8 to 12 weeks, overlaps Phase 6)

See section 4.

A keyboard launcher grows alongside Phases 3 to 6 as the first app we use ourselves (D-71, [launcher.md](launcher.md)).

Linux follows later behind `scx-platform`; Dawn, V8, Yoga, HarfBuzz and AccessKit already cover it.

## 4. Hard parts

Text shaping, editing and IME are Phase 3. Focus, scrolling, overlays and animation are Phase 4. Accessibility, images and media are Phase 5. VST3 editor windows are below.

### DAW adoption

The DAW today is Solid with Tailwind, Kobalte and TanStack Router in `src/`, Electron in `apps/desktop`, and native hosts in `native/`.

1. **Runtime services first.** V8 alone has no `fetch`, `WebSocket`, `crypto.subtle`, IndexedDB, OPFS or Workers. Convex, Better Auth and local projects need them. `scx-runtime` provides `fetch` and `WebSocket` over `NSURLSession`, and WebCrypto subset. Storage and media go behind the DAW's own interfaces (SQLite and files on desktop, IndexedDB and OPFS on web).
2. **Port views bottom-up** in a new `apps/native` workspace inside the DAW repository: meters, transport, track headers, clip lanes on `Canvas`, mixer, browser, dialogs. Kobalte components are replaced by `@scx/primitives` plus `scx-kit`. The router switches to memory history.
3. **Reuse the control platform unchanged.** `@daw-browser/control*` and `@daw-browser/desktop-protocol` stay as the boundary. The engine shell replaces Electron main and preload as the desktop adapter.
4. **Audio.** Keep the native audio host as a separate process at first, speaking the existing protocol. Meters and playhead arrive through shared memory mapped straight onto live slots. Linking the audio core in-process is a later option.
5. **VST3 editors.** Editor workers already own their plugin windows in separate processes, so no plugin view is embedded in an engine window. The engine shell adds: a window registry that tracks editor windows by plugin instance, ordering rules (editors float above the project window and hide when the app deactivates), focus hand-off so the space bar still reaches transport, and a crash path that marks the editor closed in the tree. E2E exit check: open a real plugin editor, move a parameter, confirm the engine UI updates within one frame of the protocol message, kill the worker, confirm the app survives.
6. **Cut over.** Ship the engine build beside Electron behind a channel, run the existing packaged acceptance matrix against both, then retire Electron.

## 5. Desktop shell features

| Feature | Approach |
|---|---|
| Windows | `scx::Window` specs: multiple windows, min size, full screen, title-bar styles, state restore, close-request hook for the unsaved-changes flow |
| Menus | declarative menu model from JS, mapped to `NSMenu`, with validation callbacks and the standard Edit and Window menus. Reuse the DAW's menu protocol shape |
| File dialogs | `NSOpenPanel` and `NSSavePanel` behind `platform::Dialogs`, promise-based in TS, security-scoped bookmarks |
| Updater | Sparkle 2 on macOS and WinSparkle on Windows (D-21), sharing one EdDSA-signed appcast on GitHub Releases and one signing key, behind one `scx-shell` updater interface. Background check, user-driven install, release notes |
| Crash reporting | Crashpad handler process, minidumps uploaded with consent, dSYM upload in CI, JS stack attached as an annotation |
| Signing | hardened runtime, `com.apple.security.cs.allow-jit`, nested signing of Sparkle and Crashpad helpers, `notarytool`, stapling, a CI job that verifies with `spctl` |
| Deep links | `CFBundleURLTypes` plus Apple event handler, routed to JS as an event. Universal links later |
| Windows equivalents | Win32 windows and menus, `IFileDialog`, Crashpad, Authenticode signing through Azure Artifact Signing in GitHub Actions (D-22), an installer for WinSparkle to run, URL protocol registration, and WinSparkle for updates |
| Devtools | V8 inspector over a local WebSocket (`--inspect`), source maps from the bundle, an element inspector overlay, and a frame-time HUD. Disabled in release unless a flag is set |

## 6. Testing strategy

E2E and headless come first, matching the user's preference. No unit tests are written after the code.

- **One E2E format.** A JSON script of steps (`press key`, `type`, `pointer`, `wheel`, `ime`, `wait idle`, `snap`, `tree`, `assert`). Elements are found by `key`, role or label, never by coordinates.
- **Three runners, same scripts:** the C++ headless runner, the bundled Solid app on V8 headless, and the WASM build in headless Chrome driven through `@scx/testing`.
- **Artifacts every run:** `artifacts/e2e/<suite>/<case>/` holds `*.png`, `tree.json` (elements, layout rects, styles, accessibility tree), `trace.jsonl`, `perf.json` and a contact-sheet `strip.png`. CI uploads the folder. A single command replays any case.
- **Checks:** prefer numbers from the tree dump (rects, text, states) over pixels. PNG goldens are compared with a small tolerance and kept few.
- **Determinism:** virtual clock, bundled fonts, fixed scale, the runner's own adapter in CI (WARP on Windows, paravirtual Metal on macOS); hardware adapters are checked on the owner's PC and Mac.
- **Performance gates:** `--bench` on `stress-daw` writes percentiles. CI fails on a regression above 10% against the stored baseline.
- **Isolated parts** (op decoder, text edit model, spring solver): write the list of ways each can fail first, then the code, then fuzz the decoder and the edit model.
- **Shell tests** (install, update, crash, deep link, VoiceOver and Narrator) run on a real Mac and a real Windows machine.

## 7. Risks

- **Text and IME on the web.** The WASM host uses one hidden text input and a hidden accessibility mirror (decision D-10). Browser IME quirks still need their own E2E cases.
- **Missing web platform in bare V8.** `scx-runtime` provides only `fetch`, WebSocket and WebCrypto (D-17); everything else goes behind typed services. Any DAW library that assumes other browser APIs has to be adapted, which can still grow Phase 7.
- **Two platform layers at once.** Building Win32 alongside Cocoa (D-04) slows each phase but keeps `scx-platform` honest.
- **V8 cost.** About 30 to 40 MB of binary, a slow separate build, the `allow-jit` entitlement, and upgrade work at each pinned bump. The spike measures whether its speed pays for this.
- **Solid 2 and `@solidjs/universal` are still moving.** Pin exact versions and keep the adapter small.
- **Single-thread frame model until Phase 4.** A slow Solid update blocks painting, so meters freeze during long JS tasks. The render thread in Phase 4 removes this (D-23); breaking the three threading rules before then would make it expensive.
- **Scope.** The DAW should not depend on the engine until Phase 4 exits.

## 8. Open questions for the user

None open. Answered questions are recorded in [docs/decisions.md](../docs/decisions.md).
