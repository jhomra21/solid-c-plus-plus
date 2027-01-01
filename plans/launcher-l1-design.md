# Scx-launch, step L1: design

Status: the owner answered section 9 on 2026-12-31 (D-74). Fable reviews sections 4 and 7 before the service bridge is built. Written by the parent agent.
Plan: `plans/launcher.md` (D-71). Engine parts: `plans/phase-3-design.md` section 4.9 (D-73).
References read: Switchblade (`anomalyco/switchblade`, 6aa7c66, MIT) and Rune (`anomalyco/rune`, fe9b5cfd).

## 1. Goal

Press the shortcut, type, press Return. L1 does two things: it opens apps, and it answers maths, unit and time zone questions.

Done when, on Windows and macOS:

1. The shortcut shows the window with the keyboard in the search field, and letters typed 10 ms or more after the shortcut are not lost (E3).
2. Typing finds installed apps, the best match first. Return opens the chosen one and it comes to the front.
3. `12*(3+4)`, `20% off 150`, `72 F to C` and `3pm pst in tokyo` show an answer, and Return copies it.
4. Escape, the shortcut, or clicking elsewhere hides the window, and the keyboard goes back to where it was.
5. While hidden it uses under 10 ms of CPU time in 10 seconds (P8).
6. The user can change the shortcut, and it survives a restart.
7. The owner uses it for a day on each machine and the findings are listed.

Not in L1: scrolling results, clipboard history, file search (L2); app icons, window snapping, a screen reader (L3); installer, signing, start at login, a tray icon (L4); input methods until M10; currency, because it needs the network.

## 2. What the user sees

- A window of 640 by 420 points with no title bar, on the display that has the mouse pointer, centered, its top edge at 20% of the display's height.
- A search field at the top. Below it up to 8 rows, then one line that names what Return does.
- The size never changes. So L1 needs neither transparent windows nor a resize while typing.
- Empty field: the apps used most, then the newest installed until there are 8.
- With text: an answer row first when the text is a question, then apps. The first row is selected.
- Keys: Up and Down move the selection and stop at the ends. Return runs the row. Escape clears the text, and hides the window when there is none. The shortcut hides the window when it is in front.
- The field is always empty when the window comes back.
- Two built-in rows, found by typing: "Change shortcut" (asks for a new one, checks that it can be registered, and keeps the old one if not) and "Quit Scx-launch".
- A failure is shown in the bottom line in plain words ("Could not open Figma"), never only logged.
- Light and dark follow the tokens. L1 uses the dark theme; following the system comes with L3.

## 3. Parts

```
apps/scx-launch/
  app/          Solid UI: main.tsx, search.tsx, rows.tsx, shortcut.tsx
  core/         plain TypeScript, no Solid and no engine: match.ts, usage.ts, answers/{math,units,zones}.ts
  test/         the rules of core/, their planted bugs and the measurement of answer()
  services/     C++ interfaces and the Windows and macOS versions: apps.h, storage.h
  main.cc       the executable: window, services, shortcut
```

| Goes into the engine | Stays in the app |
| --- | --- |
| Service bridge (section 4), global shortcut, hidden window, clipboard (phase 3 design, 4.9) | The list of apps, opening an app, storage of its settings, matching, ranking, answers |

`core/` needs nothing from Phase 3, so it can be written and tested now, next to M0 to M8.

### Additions to M11

Found while writing this. They go into the phase 3 design's 4.9.2:

- **Placement:** `activate()` takes an optional place: the display with the pointer, and a position on it. The phase 3 design has no way to choose the display.
- **Rounded corners:** `WindowSpec::rounded`. Windows: `DwmSetWindowAttribute` with `DWMWA_WINDOW_CORNER_PREFERENCE`. Microsoft's page calls it a hint, and says windows are not rounded in a virtual machine. macOS: to be tried in E3, either a titled panel whose title bar is hidden or a rounded layer.
- **Hide when the keyboard leaves:** `WindowSpec::hide_on_blur`, done by the engine like `kToggleWindow`, so it works while JS is busy.

## 4. The service bridge

D-17 says that desktop features are typed C++ services. None exists yet, and the DAW will need the same bridge for files, audio devices and plugins. L1 builds the smallest version that is right.

### 4.1 Shape

```cpp
// engine/services/include/scx/services/service.h
namespace scx::services {
/** What crosses the bridge: null, bool, number, string, bytes, array, object. */
class Value;

struct Failure { std::string code; std::string message; };   // code: a stable name for the app
using Reply = std::expected<Value, Failure>;

/** Runs on the service thread. It may block. It must not touch the tree, JS or the window. */
using Method = std::function<Reply(std::span<const Value> args, const CancelToken&)>;

class Registry {
 public:
  void add(std::string_view service, std::string_view method, Method);
};
}
```

```ts
// @scx/solid
export function service<T>(name: string): T;   // every method returns a promise
```

- A call never blocks the frame. JS gets a promise at once. The work runs on the service thread. The answer is put in a queue and the window is woken (`Window::wake()` may be called from any thread on both platforms: `win32_window.cc`, `cocoa_window.mm`).
- **Frame order:** input, the event buffer, **service answers**, timers, Solid's flush, microtasks, apply. All waiting answers go to JS in one call, so many answers cost one entry. A frame without answers enters JS no more often than today.
- **Order:** answers arrive in the order of the calls, because there is one thread and one queue.
- **Types:** the app writes a TypeScript type for each service, and each method checks its arguments in C++. L1 has two services, so no generator yet. The generator is worth it when the DAW brings more, and it needs its own design.
- **Limits:** at most 1,024 waiting calls and 16 MiB for one answer. Above that the promise fails with a named code.

### 4.2 The thread

D-58 H asks for a decision before any new thread. Listing the apps takes 316 ms on the owner's PC (187 entries, through the shell's AppsFolder, one run). On the frame thread that would freeze the window for dozens of frames.

- One thread per app, started on the first call, asleep when there is nothing to do.
- Two queues (calls and answers), each with one mutex. Nothing lock-free.
- Only `Value`s cross, moved and never shared. The thread has no pointer to the tree, the runtime or the window except `wake()`.
- Windows: the thread joins a single-threaded COM apartment, which the shell needs.
- **Open point for the review:** with one thread, `open` waits for a running `list`, and a call that hangs blocks every later one. Rune avoids this with more than one thread. The owner approved one thread; if the review finds that one is not enough, the owner decides again. are dropped and the running one is asked to stop. If it does not end in 1 second the process ends without it, so a hung shell extension cannot keep the app alive.

### 4.3 Reload, scripts and tests

- After a reload (`scx dev`) answers for the old script are dropped. Each call carries the number of the script that made it.
- Headless and in tests, services come from a fixture file (`--services apps.json`), answer on the next frame, and use no thread. So a script gives the same picture every time, and no test lists or opens real apps.
- The browser has no services in L1: each call fails with `unsupported`.

Rune needs no bridge, because its app code is Rust. It does run slow work off the interface thread (`crates/rune-core/src/task.rs`): `task::spawn` uses a shared group of threads that keeps up to two ready, starts another when none is free, and ends them when they are idle; `task::serve` gives a long-lived service a thread of its own, which takes its messages in order. Switchblade puts an interface per area in front of its native code, with a live and a demo version (`src/host/apps_service.blood`). The fixture follows that.

## 5. The two services

### 5.1 `apps`

```ts
type App = { id: string; name: string; alternates: string[]; installed: number };
type Apps = { list(): Promise<App[]>; open(id: string): Promise<void> };
```

**Windows, listing.** The shell's AppsFolder (`FOLDERID_AppsFolder`), which holds what the Start menu shows, desktop and Store apps alike. On the owner's PC: 187 entries, 44 of them packaged apps and 6 web links. Web links are left out. Switchblade also reads the Start menu's shortcut files, which gives it the target path and extra names; L1 does not need those.

**Windows, opening.** `ShellExecuteExW` on `shell:AppsFolder\<id>`. The id must come from the last list; any other id is refused, so the bridge cannot be used to start an arbitrary command.

**macOS, listing.** Folders, as Switchblade does: `/Applications` to depth 3, `/System/Applications` and its `Utilities` to depth 2, `~/Applications`, and Finder. The name is the localized display name; the name in `Info.plist` and the file name are alternates.

**macOS, opening.** `NSWorkspace openApplicationAtURL:configuration:completionHandler:`.

**Coming to the front.** Microsoft's page for `SetForegroundWindow` allows it to a process that "was started by the foreground process". So the app is opened first and the launcher hides after that. An app that already runs is the harder case, because it was not started by us. Experiment E5 covers both.

**When the list is read.** At the start, and again when the window is shown and the list is older than 60 seconds. The old list is used until the new one is there. The list is also stored, so the first use after a start does not wait. No file watcher: it would be a second thread, and this costs nothing while hidden.

### 5.2 `storage`

```ts
type Storage = { read(name: string): Promise<string | undefined>; write(name: string, text: string): Promise<void> };
```

- Names are fixed in C++ (`settings`, `usage`, `apps`), so a name can never leave the folder. At most 1 MiB each.
- Folder: `%LOCALAPPDATA%\Scx-launch` and `~/Library/Application Support/Scx-launch`, readable only by the user's account.
- A write goes to a temporary file, is flushed, and then replaces the old one. A file that does not parse is renamed to `<name>.broken` and the app starts with defaults and says so.
- Nothing is sent anywhere. L1 uses no network.

## 6. Search and answers (`core/`)

### 6.1 Matching

Both sides are folded: lower case, no accents. The string functions of our V8 cannot do this (E6), so `core/` has its own table, generated from the Unicode data files the engine already pins (M1's `tools/unicode`). Levels, best first:

1. the whole name
2. the start of the name
3. the start of a word in it (`code` finds "Visual Studio Code")
4. the first letters of its words, capitals in the middle of a word included (`vsc`)
5. anywhere in it
6. its letters in order, with gaps, for 3 letters or more

An alternate name counts one level lower than the name. Level always wins, except for the learned choice below.

### 6.2 Learning

After Switchblade (`src/search/usage.blood`), in a simpler form:

- each app has a score that halves every 10 days and grows by 1 on each opening; it orders apps inside one level;
- each pair of typed text and chosen app has a score that halves every 30 days. When the same app was chosen for the same text twice in a row, it comes first for that text, whatever its level.

At most 1,024 apps and 2,048 pairs are kept. A last tie is broken by name, so the order never jumps between two equal results.

### 6.3 Answers

An answer row appears only when the whole text is a question and has an answer. Otherwise there is none: no error while typing.

- **Maths:** `+ - * / ^`, parentheses, `%`, `20% off 150`, `15% of 80`, `sqrt`, `abs`, `round`, `floor`, `ceil`, `sin`, `cos`, `tan`, `log`, `ln`, `pi`, `e`. A parser of our own; `eval` is never used. Shown with at most 12 significant digits, so `0.1+0.2` is `0.3`. A bare number is not a question.
- **Units:** length, mass, temperature, volume, area, speed, time and data, with `to`, `in` or `as`. Factors are the exact definitions, each with its source in the table. An ambiguous unit has one documented meaning (a `gallon` is the US one; `uk gallon` is the other).
- **Time zones:** `3pm pst in tokyo`, `time in london`, `9:30 berlin to ny`. The answer names the day when it is not today.

**Time zone data.** Our V8 has no `Intl`, and the C++ library on Windows reads zones from the system's `icu.dll`; a comment in `microsoft/STL#1911` reports a crash with a new zone on Windows 11 26H2. So L1 brings its own table: for each zone the rule that is in force now and its changes up to 10 years ahead, generated from a pinned release of the IANA database by `tools/zones/gen-zones.ts`, with the file's hash in `deps.lock.json`. It is the same on both machines and in tests, and it is updated with the app. Zones that their rule does not describe get a list of dates (in 2026f, `Asia/Gaza` goes back on 18 October 2036, a week before its rule says). Names: the city in each zone's name, the usual abbreviations, and a short list of large cities that have no zone of their own (San Francisco, Mumbai, Beijing). `ist` and `cst` have several meanings; the table names the one we use, and the answer shows the zone's city so that a wrong guess is visible.

**Numbers.** A dot is the decimal point and a comma separates thousands in what is typed. The copied answer has no separators. Other number formats come with the settings in L2.

## 7. How it can fail

Each row becomes a check before the code it concerns (D-18). Scripts use fixture services; rows marked R run on a real desktop on both machines.

**Service bridge**

| # | Failure | Check |
| --- | --- | --- |
| 1 | A slow call freezes the window. | `[service-does-not-block]`: a method that sleeps 500 ms; typing still draws the next frame. |
| 2 | An answer arrives while the window sleeps and is seen only at the next key. | `[service-wakes]` |
| 3 | Answers come back in the wrong order or to the wrong promise. | `[service-order]`: 1,000 calls, mixed methods. |
| 4 | An answer reaches the script of before a reload. | `[service-reload]` |
| 5 | The process does not end because a call hangs. | `[service-hung-exit]`: gone within 2 seconds. |
| 6 | A method throws, or returns a wrong or huge value. | `[service-bad-answer]`: a failed promise with a code, and the app lives on. |
| 7 | JS floods the queue. | `[service-flood]` |
| 8 | Two threads touch the same data. | The service tests under a thread sanitizer on macOS (E7 checks that it works with our build). |
| 9 | An idle app with services enters JS or uses the CPU. | `[idle-no-js]`, extended |

**Apps and storage**

| # | Failure | Check |
| --- | --- | --- |
| 10 | An installed app is missing, or listed twice. | R `[apps-complete]`: against `Get-StartApps` on Windows and a list of the folders on macOS. |
| 11 | The opened app stays behind other windows. | R, E5 |
| 12 | The app was removed since the list was read. | `[open-gone]`: a message in the bottom line; the list is read again. |
| 13 | An id that is not in the list starts something. | `[open-unknown-id]`: refused. |
| 14 | A crash or a full disk while saving loses the settings. | `[storage-atomic]`: killed during 200 writes; the file is always the old or the new one. |
| 15 | A broken file stops the start. | `[storage-broken]` |
| 16 | A second copy starts and both answer the shortcut. | `[one-copy]`: the second one shows the first one's window and ends. |

**Window and keys**

| # | Failure | Check |
| --- | --- | --- |
| 17 | The shortcut is taken by another app. | `[shortcut-taken]`: on the first start the window opens by itself and asks for another one. |
| 18 | A new shortcut is saved but does not work after a restart. | R `[shortcut-persists]` |
| 19 | The window appears on the wrong display or off the screen. | R `[wake-display]`: two displays with different scales; then one is unplugged while it is hidden. |
| 20 | The old text or an old picture is seen on waking. | `[wake-empty]` |
| 21 | Return runs the row of an older text. | `[return-uses-latest]`: letters and Return in the same frame open the match for the whole text. |
| 22 | The list changes under the selection when a new app list arrives. | `[selection-stays]`: the same app stays selected. |
| 23 | It hides while the user picks a new shortcut. | `[recorder-keeps-window]` |

**Search and answers**

| # | Failure | Check |
| --- | --- | --- |
| 24 | The order of results depends on the order of the list. | tear rule `rank-is-stable`: the list is shuffled. |
| 25 | Adding a letter brings in an app that did not match before it. | tear rule `longer-matches-fewer`: holds for levels 1 to 5 at any length, and for all levels from 3 letters on (level 6 starts at 3 letters). |
| 26 | One wrong choice changes what a text finds for good. | `[learned-needs-two]` |
| 27 | Maths with a wrong order of operations, or wrong digits. | tear rule `math-equals-reference`: generated expressions against exact fractions. |
| 28 | A unit goes one way and does not come back. | tear rule `units-roundtrip`, and a table of published values. |
| 29 | A wrong hour on the days the clocks change. | tear rule `zones-equal-reference`: every zone, random times in the next 10 years, against Bun's `Intl` (only when its database release is the same; otherwise the differences are listed). |
| 30 | An app name is taken for a question (`1Password`, `7-Zip`). | `[answer-not-app]` |
| 31 | A very long or deeply nested text stalls the frame. | `[answer-limits]`: 1,000 characters and 64 levels at most. `[exact-limit]`, `[exact-work]`: a fraction is exact up to 1,024 bits, and 16,384 bits a question are reduced exactly; past either, doubles. |
| 32 | An accented or Cyrillic name is not found natively, although it is in the browser. | `[fold-in-v8]`: the same table of names in Bun and in our V8. |

Row 21 follows from 4.5 of the phase 3 design: the letters are in the field before JS runs, and the key event is handled after the `input` event in the same dispatch. The check proves it.

## 8. Steps, experiments and limits

| Step | Needs | Content |
| --- | --- | --- |
| L1a | nothing | `core/`: matching, learning, answers, the zone table. Rows 24 to 32. |
| L1b | the owner's answer to Q1 | The service bridge in the engine. Rows 1 to 9. |
| L1c | L1b | The two services on both platforms. Rows 10 and 12 to 15, E5. |
| L1d | M8, M11, L1a, L1c | The UI and the executable. All other rows. |
| L1e | L1d | Measurements, a day of use on each machine, a short report. |

L1a and L1b can run next to M1 to M8. On the PC only one of them builds or tests at a time (D-69).

- **E5 (in L1c, both machines).** Open an app that is not running and one that is, 20 times each, while another window has the keyboard. Count how often it comes to the front. Below 20 of 20: look at how Switchblade does it (`AllowSetForegroundWindow` for the process it started) before anything else.
- **E6 (done, 2026-12-31, win-release).** What works in our V8, which is built without `Intl`: `normalize()` returns its input unchanged, `toLowerCase()` changes ASCII letters only, `localeCompare()` compares code units, and `\p{...}` in a regular expression is a syntax error. Only the last one reports anything. `BigInt`, `Date` with the local time zone and `/.../iu` work. Tests of `core/` therefore run in our V8 too, not only in Bun.
- **E7 (first task of L1b).** Whether the service tests build and run under the thread sanitizer on macOS.

Limits. The plan says they are set after measuring, so these are goals until L1e:

| What | Goal |
| --- | --- |
| From the shortcut to the first frame on the screen | p95 under 50 ms |
| A typed letter | in the next frame; `work` p95 under 2 ms with 1,000 apps |
| CPU while hidden | under 10 ms in 10 seconds (P8) |
| Memory while hidden | measured and reported; it includes V8 and the GPU's share |
| `stress-daw`, `hello` | unchanged by the bridge, beyond run-to-run noise |

## 9. Owner questions (answered: option A for both, D-74)

**Q1. May the engine have one background thread for services?** D-58 H asks for your decision on every new thread.
- A. **Yes, one thread per app (recommended).** Slow work, such as listing the apps, never freezes the window. The DAW needs the same for files. Cost: two queues with a lock, which are tested.
- B. **No thread.** Simpler, but the window would freeze for about a third of a second each time the app list is read.

**Q2. May Fable review the service bridge (section 4) before it is built?** `AGENTS.md` asks for that on a new subsystem. Your personal rules allow Fable only when you say so.
- A. **Yes, sections 4 and 7 only (recommended).** The DAW will rest on this part, so a mistake costs more than the review.
- B. **No.** The parent agent's own review is enough.

## 10. Unverified

1. That an app opened through AppsFolder counts as "started by the foreground process" when the shell or a broker starts it (E5).
2. Which release format gives the zone rules most simply. Compiled zone files end with a rule for all later years; where to take a pinned copy for the generator is checked in L1a.
3. That the thread sanitizer works with our toolchain on macOS (E7).
4. The comment about the crash on Windows 11 26H2 is one person's report.
5. 316 ms for the app list is one run on one PC, through PowerShell. The C++ version is measured in L1c.
