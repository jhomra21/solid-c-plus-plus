/**
 * End-to-end test of the service bridge (step L1b, plans/launcher-l1-design.md, sections 4 and 7): typed C++ services that JS calls
 * and that answer later, with one worker thread per app (D-74). The cases run the real window loop with a real worker in
 * `scx-services-lab`, whose services `test` and `testframe` exist in debug and sanitizer builds only. Headless runs take their
 * answers from a fixture file and use no thread. Output is kept in artifacts/e2e/services/.
 *
 * Ways it can fail, written before the code (D-18). Rows 1 to 9f are the design's table, with its numbers.
 *
 *  1. A slow call freezes the window. An input during `sleep` still draws the next frame. [service-does-not-block]
 *  2. An answer is seen only at the next key. It arrives while the window sleeps, while it is hidden, during a frame, and when the
 *     worker was done before the window existed. [service-wakes]
 *  3. An answer goes to the wrong promise, or the calls of one service run out of order: 1,000 calls to two services. [service-order]
 *  4. An answer reaches the wrong script after a reload: after a good one, and after a failed one, where the old script's calls
 *     still settle and the dead script's do not. [service-reload]
 *  5. The process does not end because a call hangs. [service-hung-exit]
 *  5b. A setting saved just before "Quit" is lost: a write queued behind a slow call is on the disk, and the exit code is 0.
 *      [service-exit-writes]
 *  6. A method throws, or its answer is too large, is not valid text or has a number JSON cannot hold: a failed promise with a code,
 *     the next call works, and the error count stays 0 when the app catches it. [service-bad-answer]
 *  7. JS floods the queue: too many calls, arguments too large (counted in bytes, not letters), too many waiting answers. The last
 *     call inside each limit still works. [service-flood]
 *  8. Two threads touch the same data. The thread sanitizer runs over these cases on macOS (stage 2). First it has to be seen to
 *     report a race that is there on purpose. [race-reported]
 *  9. An idle app with services enters JS or uses the CPU, also while hidden, after a call that ended while it was hidden.
 *     [service-idle]
 *  9b. A promise settles twice or never: calls, cancels and time limits mixed in one run. The tear model service-settles-once does
 *      the same with random steps, reloads and shutdowns (stage 2). [service-settles]
 *  9c. A hung call gives silence: it fails with a code when its time is up. [service-timeout]
 *      The calls after it wait for a worker that never comes back. They fail at once, and work again once it is free. [service-busy]
 *  9d. An unknown service or an unknown method hangs the app. [service-unknown]
 *      So does a worker thread that cannot start. [service-unavailable]
 *  9e. `await`ing the service object calls a method named "then". [service-then]
 *  9f. Answers enter JS after the engine refused a batch, or a broken app can still call. [service-broken]
 *
 * Found while reading the code:
 *
 * 10. The order of a turn is not input, answers, timers, flush: a handler sees an answer before the press that came first, or a
 *     timer runs before an answer that was waiting. [turn-order]
 * 11. Every turn that runs JS draws a frame although the tree did not change, or a change made in a turn is not drawn in it.
 *     [turn-without-frame]
 * 12. Windows: the loop sleeps on an event that a window procedure queued between two waits, as macOS did
 *     (engine/platform/README.md, row 9). [queued-event-not-slept-on]
 * 13. A cancelled call still runs, or a running one never learns of it, or its promise stays open. A cancel after the answer, or a
 *     second one, does something. [service-cancel]
 * 14. The answer of a call that was cancelled or timed out arrives later and settles something, or is counted as an error.
 *     [service-late-answer]
 * 15. The worker wakes a window that has closed, or is waking it while it closes. [service-wake-after-close]
 * 16. One way of closing the window skips the shutdown (the close button, --frames, --exit-after-ms, an error), so a write is lost or
 *     the process hangs on that way only. [service-every-exit]
 * 17. Arguments that JSON cannot hold (a BigInt, a cycle, a lone surrogate) throw inside the app or stop the worker, or a method
 *     trusts an argument of the wrong type. [service-bad-arguments]
 * 18. Text, numbers and nesting change on the way through the bridge. [service-echo]
 * 19. An app that calls no service pays: a thread, more entries into JS, or another tree. [service-free]
 * 20. A failure nobody catches disappears, or is reported more than once. [service-uncaught]
 * 21. Solid 2 reports the failure of a call whose memo run was replaced or disposed, so each letter typed adds an error (section 10,
 *     point 8 of the design). [service-replaced-call]
 * 22. A method on the frame lane runs inside the call, so it can touch the tree while JS is writing it, or it starts the thread.
 *     [service-frame-lane]
 * 23. A headless run calls a real service, or hangs because it has none. [service-headless-none]
 * 24. A fixture answer arrives in the same turn or at a time that varies, so one script gives two pictures, or `wait` does not run it.
 *     [service-fixture]
 * 25. A fixture file that is missing, is not JSON or has an unknown member is found only when a call is made, or --services is
 *     accepted by a window or a C++ app. [services-flag]
 * 26. A browser page that calls a service throws or hangs. [service-unsupported]
 * 27. The test services are in a release build. [service-test-never-release]
 */
export {};
