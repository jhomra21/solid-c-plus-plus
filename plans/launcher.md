# Scx-launch: the launcher plan

Status: outline (D-71, 2026-12-29). Each step gets its own short design and failure list (D-18) before code. Step L1: [launcher-l1-design.md](launcher-l1-design.md).

A keyboard launcher for Windows and macOS: press a shortcut, type, press Return. It is the second app on scx and the first one we use every day ourselves, so it shows what the engine still lacks. The DAW stays the main app.

Reference: [Switchblade](https://github.com/anomalyco/switchblade) (MIT, written in Blood). It is a reference for behavior and for how it splits platform work, not a list of features to match.

## Shape

- **UI:** Solid, on `@scx/solid` and `@scx/primitives`, the same path the DAW will use.
- **System features:** typed C++ services (D-17), one interface per service with a Windows and a macOS implementation. The UI never knows which platform it is on.
- **Generic or launcher-only:** what any app needs (keyboard, text input, clipboard, global shortcut, hidden and borderless windows) goes into the engine. What only a launcher needs (the list of installed apps, file search, moving other apps' windows) stays in the app.
- **Linux:** later, when scx supports it.

## First version

| Feature | What it does | Needs from scx |
| --- | --- | --- |
| Open apps | Finds installed apps by name, ranks them by use, opens them | Text input, keyboard, a service bridge |
| Quick answers | Maths, unit conversions and time zones as you type; Return copies the result | Text input, clipboard write |
| Clipboard history | Search what was copied | Clipboard read and change events, a long list, storage |
| File search | Find files by name | A long list, results that arrive while you type |
| Window snapping | Moves the active window to half the screen | Global shortcuts |

## Steps, next to the engine's phases

| Step | With | Result |
| --- | --- | --- |
| L1 | Phase 3 (text, editing, IME) | The shortcut opens a window with a search field; apps open; quick answers work |
| L2 | Phase 4 (interaction) | Scrolling results, full keyboard use, an actions menu, clipboard history, file search |
| L3 | Phase 5 (accessibility, images) | App icons, screen reader support, window snapping |
| L4 | Phase 6 (desktop shell) | Installer, signing, updates, start at login |

A global shortcut and a hidden, borderless window are planned nowhere yet or only in Phase 6. L1 needs a small version of both, so they move forward.

## Hard parts

- **Waking up:** the launcher runs all day and appears on a key press. It must use no CPU while hidden and draw its first frame quickly. Limits are set in the L1 design, after measuring.
- **Keys typed too early:** letters typed right after the shortcut must reach the search field, not the app below it. Switchblade has its own code for this on macOS.
- **Clipboard privacy:** entries that password managers mark as private are never stored. History stays on the machine, readable only by the user's account.
- **macOS permissions:** moving other apps' windows needs the Accessibility permission. The app must explain this and work without it.
- **File search:** use the system's own index where possible (Spotlight, Windows Search) before building one. To be researched for L2.
- **Download size:** `scx-hello-solid.exe` is 40.6 MB, mostly V8 (`scx-hello.exe`, without JS, is 12.3 MB). Measure the compressed installer in L4.

## Decided by the owner (2026-12-31)

- **Name:** Scx-launch.
- **Place:** in this repository. It can move out when the engine's API is stable.
- **Default shortcut:** Alt+Space on Windows and Option+Space on macOS, and the user can change it. On Windows it takes the place of the shortcut for a window's system menu. Check for conflicts on both machines before building it.
- **Showing it:** D-66 covers the launcher too. No posts, downloads or announcements until all engine features are built. The code is public, because the repository is.
