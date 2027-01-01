# scx-services

Typed C++ services that an app's JS calls and that answer later (D-17, D-74). The design is `plans/launcher-l1-design.md`, section 4. The JS side is `packages/solid/src/service.ts`.

- `service.h`: `Registry` (the services of an app), `Method`, `Reply`, `CancelToken`, `Lane`.
- `provider.h`: what the JS host asks for. `Bridge` answers in a windowed app, `Fixture` in a headless run.
- `bridge.h`: the calls of a windowed app, their deadlines, the thread and the end of it.
- `outbox.h`: the only way anything reaches JS from another thread.
- `fixture.h`: answers from a file (`--services file.json`). It has no thread, so a script gives the same picture every time.
- `lab/`: `scx-services-lab`, the program of the tests, with a service that hangs, throws and waits. `model/`: `scx-services-model`, the program of the tear model. `race-lab/`: a race on purpose. The services that hang and throw, the model and the race are built only with `SCX_PLANTED_BUGS`, which no release preset has.

## Threads

An app has one service thread. It starts with the first call that needs it and sleeps when there is nothing to do. An app that calls no service has no thread and takes no lock in its turns.

| What | Who uses it |
| --- | --- |
| `CallQueue`: the calls that wait, the one that runs, what was cancelled | both threads, one mutex |
| `Outbox`: the answers that wait, which calls are open, the waker | both threads, one mutex |
| `Registry` | filled before the run, then only read |
| `Bridge`, its list of calls and deadlines, JS, the tree, the window | the frame thread only |

Both threads own the two queues together, so a thread that outlives the app touches no freed memory. Nothing is lock-free. No lock is held while JS or a method runs. The waker is called with the outbox's mutex held. That is why no wake can come after `Outbox::close()`, and why a waker may only post to the OS queue.

Each answer is put in the outbox first, and then the loop is woken. A turn of the window's loop takes the answers out after input and before timers, also while the window is hidden. It draws a frame only when an answer changed the tree.

## What a call can count on

- It never blocks the frame.
- Its promise settles exactly once, unless its script is gone. A call is open until its first answer, its timeout or its cancel, and the outbox's mutex decides which of them was first.
- Its answer goes to the script that made it, and to no other.
- Calls to one service run one at a time in call order. Nothing is promised between two services.

Three rules about what this does not say:

- **The frame thread decides about a deadline when it looks.** An answer that is there at that moment counts, even if the deadline has passed.
- **"In call order" is about answers.** A timeout or a cancel settles its own call at its own time, so it may come before the answer of an earlier call that still runs.
- **A method must not depend on the frame thread.** No proxy of a COM object that lives there, and no `SendMessage` to its windows. During shutdown the frame thread waits for the service thread and handles no messages, so such a call uses up the time limit, and the writes that wait behind it are lost.

A call over its time that is still running holds the thread. New calls fail at once with `busy` until it returns.

## The end of a run

`Bridge::shutdown()`, `Bridge::finish(code)`, then the GPU and the window.

1. No new call is taken (`closing`).
2. The calls that wait still run, so a setting saved just before "Quit" reaches the disk. They and the end of the thread have 1 second together.
3. `Outbox::close()`: after it returns the waker is never called again.
4. If the thread is still there, `finish()` flushes the output and ends the process without running any more of it (`TerminateProcess` on Windows, `_exit` on macOS).

Step 4 comes before the window and the GPU are taken down, because a thread stuck in its last steps can block that too. The flush can block in one case: the hung call holds the lock of `stdout`.

The time limit covers what runs on the thread after its function. On Windows that is all of it. On macOS it is the destructors of `thread_local` objects; what the system runs after them (`pthread_key_create` destructors) has no limit.

## Limits

| What | Limit | Code |
| --- | --- | --- |
| Calls that wait for an answer | 1,024 | `too_many_calls` |
| Arguments of a call | 1 MiB | `arguments_too_large` |
| An answer | 1 MiB | `answer_too_large` |
| All answers that wait | 16 MiB | `answers_full` |
| Time for a call | 10 s, or what the method says | `timeout` |

`packages/solid/README.md` lists every code.

## Adding a service

1. Write the methods. Each is `Reply(std::span<const Value> args, const CancelToken& cancel)`. It checks its own arguments, because they are whatever the script sent, and fails with `std::unexpected(Failure{.code, .message})`. An exception becomes `internal`.
2. What a method captures must live as long as the process, or be owned by it: a call that hangs is still inside it when the app is gone.
3. Look at `cancel.cancelled()` in long work, for example between two entries of a list. To wait, use `cancel.wait_for(limit)`, never a sleep.
4. Register it: `registry.add_service("apps", Lane::kWorker)`, then `registry.add("apps", "list", list, 30s)`. `Lane::kFrame` is for what the frame thread may do at once; it must not block. Give the function that does this to the app as `JsAppSpec::services`.
5. In the app: `service<Apps>("apps", ["list"])`, with a TypeScript type. What a method returns is not checked in JS.
6. Write its answers for headless runs in the fixture file.

On Windows the thread is in a single-threaded COM apartment and handles its messages between calls. On macOS each call has an autorelease pool.

## Tests

| What | Where |
| --- | --- |
| The bridge with its real thread, in a window; its list of failures | `tools/e2e/services.test.ts` |
| Fixtures, arguments and text | `tools/e2e/services-headless.test.ts` |
| The same rows under AddressSanitizer, on both systems | `bun run test:asan:services` |
| The same rows under ThreadSanitizer | `bun run test:tsan:services` (macOS) |
| That ThreadSanitizer reports a race of ours: a lock of the outbox left out | `bun run test:tsan` (macOS) |
| Every order of two threads that the model can reach, and its planted bugs | `bun run test:tear:models`, `bun run test:tear:plant:services` (`tools/tear/README.md`, "Step L1b") |

`src/steps.h` names the points where the model stops the threads. In a release build they are nothing.
