import { createEffect, createMemo, createRoot, createSignal, flush, onCleanup, render } from "@scx/solid";

import { report, test } from "./shared.ts";

/**
 * [service-replaced-call] what a search box does: each letter runs the memo again, and the call of the run before is not wanted any more.
 * Solid must ignore how that one ends, whether the app cancels it or it fails by itself.
 */

const LAST = 5;
const [query, setQuery] = createSignal(0);
const [shown, setShown] = createSignal("none");

const dispose = createRoot((end) => {
  const cancelled = createMemo(() => {
    const now = query();
    // All but the last would hold the worker for a minute if the cancel did not reach them.
    const call = test.sleep(now === LAST ? 0 : 50_000);

    onCleanup(() => call.cancel());

    return call.then(() => now);
  });

  const failed = createMemo(() => (query() === LAST ? test.echo("kept") : test.fails("replaced", "nobody should see this")));

  createEffect(
    () => `${cancelled()} ${String(failed())}`,
    (text) => {
      setShown(text);
      report("found", text);
    },
  );

  return end;
});

/** One whose owner goes away while the call waits. */
const disposeEarly = createRoot((end) => {
  const gone = createMemo(() => {
    const call = test.sleep(50_000);

    onCleanup(() => call.cancel());

    return call;
  });

  createEffect(gone, () => report("gone", "was not disposed"));

  return end;
});

render(() => (
  <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }}>
    <text key="label" style={{ fontSize: 20, textColor: "#ffffff" }}>{shown()}</text>
  </view>
));

setTimeout(() => {
  for (let letter = 1; letter <= LAST; letter += 1) {
    setQuery(letter);
    // Each letter is its own update, as each key press is. No answer can come in between.
    flush();
  }

  disposeEarly();
  void test.echo().then(() => test.echo()).then(() => {
    report("done", true);
    dispose();
  });
}, 0);
