# Scx-launch, step L1: design

Status: ready to build. The owner answered section 9 on 2026-12-31 (D-74). Written by the parent agent; Fable reviewed sections 4 and 7 the same day, and section 11 lists what changed.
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

Built in L1b. What it is now, with its rules and limits, is in `engine/services/README.md`; where this section and that file differ, the changes are listed in 4.4.

D-17 says that desktop features are typed C++ services. None exists yet, and the DAW will need the same bridge for files, audio devices and plugins. L1 builds the smallest version that is right.

### 4.1 Shape

```cpp
// engine/services/include/scx/services/service.h
namespace scx::services {
/** A JSON value: null, bool, number, string, array, object. */
using Value = json::Value;                                   // moved from engine/scx/src/json.h
struct Failure { std::string code; std::string message; };   // code: a stable name for the app
using Reply = std::expected<Value, Failure>;

/** Where a service's methods run. App code does not see it, so more can be added later. */
enum class Lane : std::uint8_t { kFrame, kWorker };

/** On kWorker it may block, and it must not touch the tree, JS or the window. */
using Method = std::function<Reply(std::span<const Value> args, const CancelToken&)>;

class Registry {
 public:
  void add_service(std::string_view service, Lane);
  void add(std::string_view service, std::string_view method, Method, std::chrono::seconds deadline = 10s);
};

/** The only way anything reaches JS from another thread. One mutex. */
class Outbox {
 public:
  void answer(SessionId, CallId, Reply);   // a second answer to one call is dropped and counted
  std::vector<Item> take();                // frame thread. Item is an answer or, later, an event
  void close();                            // after it returns, the waker is never called again
};
}
```

```ts
// @scx/solid
export type ServiceCall<T> = Promise<T> & { cancel(): void };
export class ServiceError extends Error { readonly code: string }
export function service<T>(name: string, methods: readonly (keyof T & string)[]): T;

// packages/solid/src/host.ts, added to Host
serviceCall(id: number, service: string, method: string, argsJson: string): number;   // 0, or why it was refused
onAnswers(callback: (answers: readonly (readonly [id: number, ok: 0 | 1, json: string])[]) => void): void;
```

The array in `onAnswers` stands for whatever the JS runtime can build: it has no arrays today (`runtime.h`), so the first version may call the function with three plain arguments per answer, inside one entry.

- **A call never blocks the frame.** JS gets a promise at once.
- **Turn, not frame.** Answers are delivered in the turn of the window loop that finds them, whether or not a frame is drawn and whether or not the window is visible. Order of a turn: input, the event buffer, **service answers**, timers, Solid's flush, microtasks, apply. A frame follows only when the tree changed. This needs a small change in `run_loop.cc`: today JS runs only inside `on_frame`, and a hidden window draws no frame, so answers would wait for the next shortcut.
- **Waking.** The worker puts the answer in the outbox, then wakes the loop. The loop looks in the outbox before and after every wait, so a wake that a system dialog swallowed costs nothing. `Window::wake()` is protected today and becomes public. On Windows, `wait_events` also gets the guard that macOS has (`if (!pending_.empty()) return poll_events();`), which closes the open item in `plans/handoff.md`.
- **Order.** Calls to one service run one at a time, in call order, and their answers reach JS in that order. Nothing is promised between two services. This stays true if a service gets its own thread one day.
- **Text on the wire.** Arguments and answers cross as JSON text. The worker parses and prints; JS uses `JSON.parse`. Our JS runtime has no arrays and no way to list an object's keys, so a structured `Value` would need new code in both JS backends for no gain in L1.
- **An explicit list of methods.** `service()` does not return a proxy that answers every name. Such an object would have a `then`, so `await`ing it would call a service method named "then".
- **Cancelling.** A call that has not started is removed. A running one sees its token. Either way the promise fails with `cancelled`. In Solid: `onCleanup(() => call.cancel())` inside the memo that made the call.
- **Deadline.** Each method has one, 10 seconds unless it says otherwise. When it passes, the promise fails with `timeout`, and further calls to that lane fail at once with `busy` until the worker is free. So a hung call gives a message, not silence. Opening an app gets 60 seconds, because Windows may be waiting for the user to allow it.
- **Every promise settles exactly once**, unless its script is gone.
- **Types.** The app writes a TypeScript type for each service, and each method checks its arguments in C++. What a method returns is not checked in JS. L1 has two services, so no generator yet; it is worth it when the DAW brings more, and needs its own design.
- **Limits.** 1,024 waiting calls, 1 MiB for the arguments of a call and for an answer, 16 MiB for all waiting answers. The size is checked before anything is copied.

**Later, without replacing this:**

- *Events from a service* (a shortcut fired, a device was unplugged). M11 needs the first one. The outbox item and the JS side are tagged `answer` or `event` from the first version, and `on(name, handler)` is reserved.
- *Large binary data.* A buffer that moves into an `ArrayBuffer` without a copy. What is drawn never crosses: waveform data goes from a service to a buffer in the engine, and JS holds a handle.
- *More threads.* A new lane, with its own owner decision (D-74).
- *The browser.* `service()` asks for a provider written in JS first, so storage can come to the web with no change in app code. In L1 every call there fails with `unsupported`.

### 4.2 The thread

D-58 H asks for a decision before any new thread; D-74 is that decision. Listing the apps takes 316 ms on the owner's PC (187 entries, through the shell's AppsFolder, one run). On the frame thread that would freeze the window for dozens of frames.

- One thread per app, started on the first call, asleep when there is nothing to do. If it cannot be started, every call fails with `unavailable`.
- Two queues (calls and answers), each with one mutex. Nothing lock-free. Both are owned jointly with the worker, so a worker that outlives the app's shutdown never touches freed memory.
- The thread has no pointer to the tree, the runtime or the window. It wakes the window only through the outbox.
- Code that crosses threads is the same on both platforms, so the thread sanitizer on macOS covers it. Today `Win32Window::wake()` reads `hwnd_` while `request_close()` may be writing it; `Outbox::close()` runs before the window closes, under the mutex that a wake also takes.
- Windows: the thread joins a single-threaded COM apartment, which the shell needs. It therefore waits with `MsgWaitForMultipleObjectsEx` and handles messages. macOS: each call gets an autorelease pool.
- A C++ exception in a method becomes the code `internal`. The thread goes on.

**Is one thread enough?** Yes for L1, with two rules in the app, because `open` must not wait for a running `list`: the list is not read while the launcher is in use (5.1), and opening an app first cancels a `list` that runs. `list` looks at its token between two entries. Rune has more threads for the general case; the DAW will show whether we need them.

**Shutdown.**

1. The bridge takes no new calls (`closing`).
2. Calls that are queued still run, for at most 1 second together, so a setting saved just before "Quit" reaches the disk.
3. `Outbox::close()`, then the window closes.
4. If the worker has not ended, the process flushes its own output and ends at once: `TerminateProcess` on itself on Windows, `_exit` on macOS. Microsoft's page for `ExitProcess` names this case: "if you do not know the state of all threads in your process, it is better to call TerminateProcess". A normal return from `main` could hang on a lock that the stuck thread holds.

### 4.3 Reload, a broken app, scripts and tests

- **Reload.** Each JS session has an id that is never used again, and a call carries it. An answer is delivered only to the session it belongs to, while that session is the live one. When a session is destroyed, its calls that have not started are removed. A failed reload destroys only the new session, so the calls of the old script, which goes on running, still settle. The table of promises lives in JS and dies with its session.
- **Broken app** (the decoder refused a batch, D-61 Q5): answers are dropped without entering JS, and `serviceCall` refuses.
- **An uncaught failure** is an unhandled rejection, which the engine reports and counts as an error. The launcher catches every service failure and shows it.
- **Scripts.** Headless, services come from a fixture file (`--services apps.json`), answer in the next turn and use no thread. So a script gives the same picture every time, and no test lists or opens real apps.
- **Tests of the bridge itself** cannot use fixtures, because those have no thread. They run a windowed test host with a real worker and the service `test` (`sleep(ms)`, `hang()`, `throws()`, `echo(value)`), which exists in debug and asan builds only, like the planted bugs.

Rune needs no bridge, because its app code is Rust. It does run slow work off the interface thread (`crates/rune-core/src/task.rs`): `task::spawn` uses a shared group of threads that keeps up to two ready, starts another when none is free, and ends them when they are idle; `task::serve` gives a long-lived service a thread of its own, which takes its messages in order. Switchblade puts an interface per area in front of its native code, with a live and a demo version (`src/host/apps_service.blood`). The fixture follows that.

### 4.4 As built (L1b)

What differs from the text above, or was open in it:

- **The end of a stuck run comes before the window is taken down.** The second of 4.2 covers the calls that wait and the end of the thread itself, because code that a service loads can hang there too. If the thread is still there, the process ends before the GPU and the window are destroyed.
- **The window may stay on the screen for that second.** When M11 adds hiding, an app that quits hides its window first.
- **A deadline is decided when the frame thread looks.** An answer that is there at that moment counts.
- **A timeout or a cancel may overtake.** The order of answers is promised for answers only.
- **A method must not depend on the frame thread,** which handles no messages while it waits at the end.
- **A cancelled call that nobody catches is an error,** like any other failure. Solid itself ignores the promise of a run that was replaced.
- **The host takes only ids that rise.** One that was used before is a `TypeError`.
- **Only an answer of a service counts as dropped** in the report at the end of a run, not a timeout that came second.
- **`onAnswers` calls its function with four plain arguments for each answer** (`tag`, `id`, `ok`, `json`), all in one entry.
- **The fixture has the limits of the bridge,** so a headless run does not accept what a window refuses.

## 5. The two services

### 5.1 `apps`

```ts
type App = { id: string; name: string; alternates: string[]; installed: number };
type Apps = { list(): Promise<App[]>; open(id: string): Promise<void> };
```

**Windows, listing.** The shell's AppsFolder (`FOLDERID_AppsFolder`), which holds what the Start menu shows, desktop and Store apps alike. On the owner's PC: 187 entries, 44 of them packaged apps and 6 web links. Web links are left out. Switchblade also reads the Start menu's shortcut files, which gives it the target path and extra names; L1 does not need those.

**Windows, opening.** `ShellExecuteExW` on `shell:AppsFolder\<id>`. The id must come from the last list that C++ made itself, never from the stored one, which JS writes. Any other id is refused with `not_found`, so the bridge cannot be used to start an arbitrary command. An id from the stored list that is used before the first `list` has answered waits for that answer. Web links are left out in C++, or their ids could be opened.

"No arguments" means that nothing from JS reaches the system but an id of the list. A shortcut of the Start menu keeps the arguments that are saved in it, and a shortcut to a document opens the document, because that is what the Start menu does. Installed web apps (a browser with `--app-id`) and developer prompts (`cmd` with `/k`) need it.

**macOS, listing.** Folders, as Switchblade does: `/Applications` to depth 3, `/System/Applications` and its `Utilities` to depth 2, `~/Applications`, and Finder. The name is the localized display name; the name in `Info.plist` and the file name are alternates.

**macOS, opening.** `NSWorkspace openApplicationAtURL:configuration:completionHandler:`.

**Coming to the front.** Microsoft's page for `SetForegroundWindow` allows it to a process that "was started by the foreground process". So the app is opened first and the launcher hides after that. An app that already runs is the harder case, because it was not started by us. Experiment E5 covers both.

**When the list is read.** At the start; again after the window hides, when the list is older than 60 seconds; and when a typed text finds no app, at most once in 10 seconds, so that an app installed a moment ago is found. Not when the window is shown: with one thread, Return would then wait for the list, and that is how a launcher is used. The old list is used until the new one is there. The list is also stored, so the first use after a start does not wait. No file watcher: it would be a second thread, and this costs nothing while hidden.

### 5.2 `storage`

```ts
type Storage = { read(name: string): Promise<string | null>; write(name: string, text: string): Promise<void> };
```

- Names are fixed in C++ (`settings`, `usage`, `apps`), so a name can never leave the folder. At most 1 MiB each.
- Folder: `%LOCALAPPDATA%\Scx-launch` and `~/Library/Application Support/Scx-launch`, readable only by the user's account.
- A write goes to a temporary file, is flushed, and then replaces the old one. What this promises: the old text or the new one, whole, also after a crash of the process or the system. After a power cut the last save may be missing. A file that does not parse is renamed to `<name>.broken` and the app starts with defaults and says so.
- Nothing is sent anywhere. L1 uses no network.

### 5.3 As built (L1c, 2027-01-01)

The code is in `apps/scx-launch/services`, the types in `apps/scx-launch/app/services.ts`, the codes and limits in `apps/scx-launch/README.md`. Where it differs from 5.1 and 5.2, or adds to them:

- **`installed`.** AppsFolder has no date for any of the 187 entries on the owner's PC: `System.ItemDate` is empty and the created, modified and accessed dates are absent. It does give the target of a shortcut (143 entries) and the folder of a package (44). So `installed` is when that file or folder was made, read only on a fixed disk of this computer, and 0 otherwise. macOS uses the date the bundle was added to its folder, then the date it was made.
- **An open that shows a dialog.** AppsFolder ignores `SEE_MASK_FLAG_NO_UI`. For a shortcut whose program is gone it asks "Do you want to delete this shortcut?", for a damaged program it says "This app can't run on your PC", and the call waits behind the dialog. This was seen with `lpFile`, with an item list, and with the context menu of the item. So the target is looked at before: a missing one gives `not_found`, an `.exe` that is no 32-bit or 64-bit Windows program gives `open_failed`. All 104 `.exe` targets on the owner's PC pass. Another dialog, for example from a handler of a `steam://` link, would still hold the service thread until it is answered; calls then fail with `timeout` and `busy`.
- **Opening uses the id and nothing else.** The item is looked up again from C++'s own copy. A program that already runs as the user can replace an app between the list and the open. It could also start anything itself, so this is accepted.
- **The folder on Windows** has its own access list (the user, SYSTEM, Administrators), because on the owner's PC a second group may read `%LOCALAPPDATA%`. A folder that is already there keeps its list.
- **Where the folder is.** `SHGetKnownFolderPath` follows a changed `USERPROFILE`. So the account's registry value is read and filled in with `ExpandEnvironmentStringsForUser`. On macOS the account database is asked, not `HOME`.
- **Replacing a file on Windows** is a rename through the open handle with POSIX semantics. `ReplaceFileW` has documented failures that leave the old file gone or under another name.
- **The flush.** On macOS `fsync` alone cannot keep the promise of 5.2. Its page says that the drive "may also re-order the data so that later writes may be present, while earlier writes are not", so the rename could be stored without the text. `F_BARRIERFSYNC` can: `fcntl(2)` says that what was flushed is "guaranteed to be persisted before any other I/O that would follow the barrier", and names a valid state where the order matters and not the moment as its use. Apple's "Reducing disk writes" recommends it over `F_FULLFSYNC` for most apps. Measured on the hosted macOS 26.7 runner (APFS, a virtual disk), a save of 200,000 bytes, medians of 3 runs of 100: no flush 0.4 ms, `fsync` 1.2 ms, the barrier 2.0 ms, `F_FULLFSYNC` 1.8 ms, `fsync_volume_np` 9.7 ms. A real drive is not measured; there the full flush has more to wait for. Windows uses `FlushFileBuffers`, and then the rename. No test cuts the power.
- **Cleaning up** takes only names that a write makes: `settings`, `usage` or `apps`, the process id, `-`, letters and digits, `.scx-tmp`. On macOS a file that cannot be opened or locked stays. A failure on the way ends the cleaning, not the write.
- **The 1 MiB** is the file's limit. The bridge counts a text as JSON inside JSON, with two bytes for each quote, so a text with many quotes reaches the bridge's limit first (`arguments_too_large`). What could be written can be read back.
- **E5 on the owner's PC:** 20 of 20 for an app that is not running, 20 of 20 for one that is, about 80 ms after the open. `AllowSetForegroundWindow` is not needed for that. The same run shows that Windows was not strict then: a process with no right to the front got it as well, in all 40 rounds. So the count does not prove the rule of 5.1 for a stricter desktop.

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

**Service bridge** (on the windowed test host of 4.3; most of it needs no real desktop)

| # | Failure | Check |
| --- | --- | --- |
| 1 | A slow call freezes the window. | `[service-does-not-block]`: `sleep(500)`; an input during it still draws the next frame. |
| 2 | An answer is seen only at the next key. | `[service-wakes]`: it arrives while the window sleeps, while it is hidden, during a frame, and before the window exists. |
| 3 | An answer goes to the wrong promise, or the calls of one service run out of order. | `[service-order]`: 1,000 calls to two services. A planted bug that swaps two ids fails it. |
| 4 | An answer reaches the wrong script after a reload. | `[service-reload]`: a good reload; and a failed one, after which the old script's calls still settle and the dead script's do not. |
| 5 | The process does not end because a call hangs. | `[service-hung-exit]`: gone within 2 seconds. |
| 5b | A setting saved just before "Quit" is lost. | `[service-exit-writes]`: a write queued behind a slow call is on the disk, and the exit code is 0. |
| 6 | A method throws or its answer is too large. | `[service-bad-answer]`: a failed promise with a code; the next call works; the error count stays 0 when the app catches it. |
| 7 | JS floods the queue. | `[service-flood]`: too many calls, arguments too large, too many waiting answers. |
| 8 | Two threads touch the same data. | The rows above under a thread sanitizer on macOS (E7 checks that it works with our build). |
| 9 | An idle app with services enters JS or uses the CPU. | `[idle-no-js]`, extended; also hidden, after a call that ended while it was hidden. |
| 9b | A promise settles twice or never. | tear model `service-settles-once`: random calls, cancels, reloads and shutdowns. |
| 9c | A hung call gives silence. | `[service-timeout]`, and `[service-busy]` for the calls after it. |
| 9d | An unknown service or method, or a thread that cannot start, hangs the app. | `[service-unknown]`, `[service-unavailable]`: a code each. |
| 9e | `await`ing the service object calls a method. | `[service-then]` |
| 9f | Answers enter JS after the engine refused a batch. | `[service-broken]` |
**Apps and storage**

| # | Failure | Check |
| --- | --- | --- |
| 10 | An installed app is missing, or listed twice. | R `[apps-complete]`: against `Get-StartApps` on Windows and a list of the folders on macOS. |
| 11 | The opened app stays behind other windows. | R, E5 |
| 12 | The app was removed since the list was read. | `[open-gone]`: the code `not_found`, a message in the bottom line; the list is read again. |
| 13 | An id that is not in the list starts something. | `[open-unknown-id]`: refused; and an id from the stored list, used before the first `list` answers, opens after it. |
| 14 | A crash or a full disk while saving loses the settings. | `[storage-atomic]`: killed during 200 writes; the file is always the old or the new one. |
| 15 | A broken file stops the start. | `[storage-broken]` |
| 16 | A second copy starts and both answer the shortcut. | `[one-copy]`: the second one shows the first one's window and ends. The engine does it, like `kToggleWindow`, without the bridge. |
| 16b | Return waits for the app list. | `[open-before-list]`: `open` during a slow `list` cancels it and runs within 50 ms. |

Found before the code of L1c was written (2027-01-01); 10l, 13g, 14j to 14m and 16d to 16g after its review, before their fixes. A letter continues the row of the same number.

| # | Failure | Check |
| --- | --- | --- |
| 10b | Two apps with one name become one, or one app with two entries is listed twice under one id. | `[apps-duplicates]`: two entries with one name both stay; no id comes twice. |
| 10c | One name that is not valid Unicode (a lone surrogate), is empty, or has control characters makes the whole answer `bad_answer`. | `[apps-odd-names]`: such an entry is repaired or left out, and the others are there. |
| 10d | One broken entry ends the list: a shortcut whose target is gone, a bundle with no or a damaged `Info.plist`. | `[apps-broken-entry]` |
| 10e | A folder that is missing or may not be read fails the list, for example no `~/Applications`. | `[apps-missing-folder]` |
| 10f | macOS: a link to a folder above makes the walk endless, or an app reached by two paths is listed twice. | `[apps-links]` |
| 10g | Thousands of apps, or very long names, take the answer over 1 MiB, and there is no list at all. | `[apps-many]`: the list stops below the limit, and what was left out cannot be opened. |
| 10h | A list that was cancelled half way replaces the last complete one. | `[apps-cancelled-list]`: an app behind the point of the cancel still opens. |
| 10i | The system fails in the middle of the list, and the half is taken for the whole. | `[apps-half-list]`: the code `list_failed`; the last complete list stays. |
| 10j | `installed` is in the wrong unit, counts from 1601, is negative, or is a guess when the system does not say. | `[apps-installed]`: a program made a moment ago has a time within minutes of now; one with no source has 0. |
| 10k | Reading the time of a target on a network drive that is gone holds the list for many seconds. | `[apps-remote-target]`: a target that is not on a local disk is not touched, and has 0. |
| 10l | A cancel that comes after the last entry, or while a source with no entries is still at work, is not seen, and the new list replaces the old one. | `[apps-cancelled-late]`: what was in the old list still opens. |
| 12b | The system shows a dialog of its own for an app that is gone or a shortcut that is broken, and the service thread waits behind it. | `[open-no-dialog]`: a code, and no new window of our process or the shell. |
| 12c | The user refuses the permission prompt, and it looks like a fault. | `[open-refused]`: the code `refused`. The prompt itself cannot be answered by a test, so the check gives the system's error number to the code that names it. |
| 12d | macOS: the completion handler comes after the call was cancelled, ran out of time or the app is gone, and writes to freed memory. | `[open-late-handler]`, under both sanitizers. |
| 12e | An `open` that never ends holds the process at the end, or does not hear a cancel. | `[open-hung-exit]` |
| 12f | macOS: opening needs the main run loop, which does not run while the app shuts down. | `[open-at-exit]`: an `open` queued before the window closes still starts the program. |
| 12g | The system cannot start the app for another reason (damaged, not for this processor), and the call reports success. | `[open-fails]`: the code `open_failed`. |
| 13b | The id of a web link opens the browser, although the link is not in the list. | `[open-web-link]`: `not_found`. |
| 13c | An id that is nearly one of the list gets through: other letter case, `shell:` in front, `..`, quotes, arguments behind it, a NUL in the middle, a path to a program. | `[open-near-id]`: each is `not_found`, and nothing starts. |
| 13d | An argument of the wrong type, none, or too many reaches the system. | `[apps-bad-arguments]`: `bad_arguments`. |
| 13e | The opened program gets a command line that holds text from JS. Arguments that are saved in a shortcut are not a failure (5.1). | `[open-no-arguments]`: the program writes down what it got, which is nothing for a shortcut that has none. |
| 13f | `open` is called first and the list it makes fails or is cancelled, and the id is opened all the same. | `[open-first-list-fails]`: the code of the list, and nothing starts. |
| 13g | `open` makes the list itself and is cancelled after the last entry of it, and the app starts all the same. | `[open-cancelled-late]`: nothing starts, also when the list does not look at the cancel. |
| 14b | Two processes write at the same time and use one temporary file, so the result is a mixture. | `[storage-two-writers]`: always one of the two texts, whole. |
| 14c | Another program (an antivirus, a backup) has the file open, and the write or read fails at once. | `[storage-shared]`: tried again for a short time; then the code `locked`, and the old text is there. |
| 14d | The disk is full in the middle of a write: the old file is damaged, or the temporary one stays. | `[storage-full]`: a planted failure of the write; the code `write_failed`. |
| 14e | The folder does not exist yet, or was deleted while the app runs. | `[storage-folder]`: made again at the next write; a read gives `null`. |
| 14f | The folder may not be written, or a file has its name. | `[storage-read-only]`: a code, and reading goes on. |
| 14g | Temporary files of killed processes pile up, or cleaning them up deletes that of a running process. | `[storage-leftover]` |
| 14h | The file, or a temporary one, is a link to somewhere else, and the write changes the file behind it. | `[storage-links]`: the link is replaced, its target is not touched. |
| 14i | Another account of the computer can read the folder. | `[storage-private]`: macOS 0700 and 0600. Windows: only the user, SYSTEM and Administrators, also when the folder above lets others in (on the owner's PC `%LOCALAPPDATA%` gives a second group the right to read). |
| 14j | The clean-up deletes a file that only ends like ours, such as `notes.scx-tmp`. | `[storage-leftover]`: only `settings`, `usage` or `apps`, then the mark we make, then the ending. |
| 14k | macOS: a temporary file that cannot be opened or locked is deleted, although nobody knows whether it is in use. | `[storage-leftover]`: it stays. |
| 14l | The disk fails while the clean-up goes through the folder, and the write fails with it. | `[storage-leftover-fails]`: a planted failure of the step; the write is done. |
| 14m | The system crashes or the power goes, and the rename is on the disk before the text it names. | No test can do this. The order comes from the systems' documentation (5.3). |
| 15b | `write` saves what `read` will refuse: not JSON, not UTF-8, nested too deep. | `[storage-write-refuses]`: `not_json`, and the old text stays. |
| 15c | A file over the limit, put there by something else, is read into memory whole. | `[storage-limits]`: the size is looked at first; the last size that fits goes both ways. |
| 15d | Renaming a broken file fails, and the file is lost, or every start fails for ever. | `[storage-broken-stuck]`: `broken` all the same, the file is untouched, and a write works. |
| 15e | An older `.broken` file stops the renaming. | `[storage-broken]`: it is replaced. |
| 15f | A file that could not be read for a moment is taken for a broken one and renamed. | `[storage-shared]`: still there under its name. |
| 15g | A name from JS leaves the folder: `..`, a path, `settings.json`, `SETTINGS`, `settings:x`, `con`, a NUL. | `[storage-names]`: `unknown_name`, and no file is made. |
| 15h | A flag or an environment variable moves the folder of the released program. | `[storage-no-override]`: the release library reads none; only the lab's own source has one. |
| 16c | The tests leave a Start menu entry, a bundle, a process or a file behind, or touch an app of the owner. | `[leaves-nothing]`: looked at after all rows, also when one failed. |
| 16d | A test opens an app of the owner that has the name of ours. | `[probe-one-name]`: random names, opened by the exact id, and two entries with the name are an error. |
| 16e | Making an entry or a bundle fails half way, and the half stays. | `[probe-half-made]` |
| 16f | A test ends a process by an id it wrote down earlier, and the id belongs to another program by now. | `[probe-own-process]`: the program of the process is looked at first. |
| 16g | The tests fail on a computer where the launcher is used, or change its files. | `[storage-no-override]`: compares the paths, and the folder before and after. |

Accepted: a program that already runs as the user can replace an installed app between `list` and `open`. It can do the same to the Start menu, so the launcher gives it nothing new.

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
| L1b | M0 merged (both change `packages/solid`) | The service bridge in the engine, and the loop change. Rows 1 to 9f. |
| L1c | L1b | The two services on both platforms. Rows 10, 12 to 15 and 16b, E5. |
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

1. Partly answered in L1c: the opened app was in front 40 of 40 times (5.3). Whether it has the right to it when Windows is strict is still open, and packaged apps were not tried.
2. Which release format gives the zone rules most simply. Compiled zone files end with a rule for all later years; where to take a pinned copy for the generator is checked in L1a.
3. Answered in L1b (E7): the thread sanitizer works with our toolchain on the macOS runner. It reports a race that is there on purpose, and is quiet on the same work under a lock and on two apps with a window.
4. The comment about the crash on Windows 11 26H2 is one person's report.
5. Answered in L1c: the C++ list takes 268 ms at the median and 280 ms at worst over 10 fresh processes on the owner's PC (181 entries, debug build), and 217 ms when it is repeated in one process.
7. Answered in L1c from Microsoft's pages, not by experiment: a refusal comes back from the call itself as `ERROR_CANCELLED`, and without `SEE_MASK_ASYNCOK` "the calling thread waits until the new process has started". So the call waits for the user's answer. No test showed the prompt.
8. Answered in L1b: Solid 2.0.5 ignores the rejection of a call whose memo run was replaced or disposed, on V8 and on JavaScriptCore (`[service-replaced-call]`). The wrapper swallows nothing.

## 11. Changes after Fable's review (2026-12-31)

Checked against the code before they were taken over:

1. Answers belong to a turn of the loop, not to a frame. Before, they were stuck while the launcher was hidden.
2. The list is no longer read when the window is shown, and `open` cancels a running `list`. Before, opening an app would often have waited for the list.
3. The order is promised inside one service only.
4. Queued writes still run when the app quits; a stuck thread cannot block the exit; calls have a deadline.
5. Calls belong to a session, so a failed reload does not lose the running script's answers.
6. JSON text crosses the bridge, and `service()` takes a list of methods.
7. Cancelling is defined, and events have a reserved place.
8. Eight rows for failures that were missing, and a test host with a real thread.

Not taken over: leaving a stuck process with `ExitProcess`. Microsoft's page recommends `TerminateProcess` for that case. Added here: the list is also read when a text finds nothing, because otherwise a newly installed app would be missing on the first try.
