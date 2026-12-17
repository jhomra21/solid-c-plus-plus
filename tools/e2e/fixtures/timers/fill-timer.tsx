import { createSignal, render } from "@scx/solid";

/** A box that changes its fill when a 400 ms timer fires: what --at and a script's wait must make happen. */

const [late, setLate] = createSignal(false);

render(() => <view key="box" style={{ widthPercent: 100, heightPercent: 100, fill: late() ? "#cc3333" : "#336699" }} />);

setTimeout(() => {
  setLate(true);
}, 400);
