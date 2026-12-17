import { createSignal, render } from "@scx/solid";

/**
 * The first timer (300 ms, after the first frame) sets a second one for 50 ms later, which changes the fill. Both print the
 * wall time to the console, so the test can tell when each fired and compare it with the frame that showed the change.
 */

const [done, setDone] = createSignal(false);

render(() => <view key="box" style={{ widthPercent: 100, heightPercent: 100, fill: done() ? "#cc3333" : "#336699" }} />);

setTimeout(() => {
  console.log(`t1:${Date.now()}`);
  setTimeout(() => {
    console.log(`t2:${Date.now()}`);
    setDone(true);
  }, 50);
}, 300);
