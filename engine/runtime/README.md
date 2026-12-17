# scx-runtime

The globals every JS host gives its app, written against `scx::js::Runtime` and `scx::Clock` only (no V8, no JavaScriptCore). Phase 2, M2 (D-61).

- `install_globals` (`globals.h`): `console` (to a `ConsoleSink`), `queueMicrotask` and `performance.now()`. `performance.now` reads `Clock::now_precise()`, the same clock the timers use: virtual in a headless run (so a 10 ms timer sees exactly 10), real in a window (never goes backwards).
- `Timers` (`timers.h`): `setTimeout`, `setInterval`, `clearTimeout`, `clearInterval` on that clock. The host asks `next_due()` for the earliest due time (the windowed loop's `FrameHandler::deadline()`) and calls `run_due(now, invoke)` to run what is due; `invoke` makes each callback its own entry into JS.

The rules are the HTML ones, so a Solid or browser library behaves as it does in a page:

| Rule | Here |
| --- | --- |
| Order | Due time, then creation order. |
| One pass | `run_due` runs the timers that existed when it began. A timer a callback creates, and an interval's next arming, wait for the next pass, so `setInterval(f, 0)` cannot starve a frame. |
| Intervals | Armed again before the callback runs, so `clearInterval` inside it works. |
| Nesting | After five levels of nested timers a delay is at least 4 ms. |
| Arguments | A callback that is not a function is a `TypeError` and nothing is evaluated. NaN, negative and missing delays are 0; a delay clamps at 2^31-1 ms; extra arguments reach the callback; an unknown id does nothing. |
| Errors | A throwing callback is reported by the host; the later timers still run. |
| Teardown | State lives in a shared object, so a host function still held by JS after the `Timers` is gone does nothing. |

Known difference: a non-function *object* (for example `setTimeout({}, 0)`) is accepted and fails when it fires, as a reported error; the JS interface has no "is callable" query.

Frame order of a window with a JS app (plans/phase-2-design.md section 4): input records, hit-test and the event buffer (events reach JS in M3); the timers that are due; `__scx_frame`; the microtask drain; apply; layout; paint; present. A frame with no events, no due timers and no requested work enters JS zero times (E2E `[idle-no-js]`).

E2E: `tools/e2e/timers.test.ts` (the failure list is in its header), artifacts in `artifacts/e2e/timers/`. Links `scx::js` and `scx::core`.
