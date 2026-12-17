import { createSignal, render } from "@scx/solid";

/** An interval of 0 ms that counts: a window must keep drawing the count while it runs. */

const [count, setCount] = createSignal(0);

render(() => (
  <view key="box" style={{ widthPercent: 100, heightPercent: 100, fill: "#336699" }}>
    <text key="count" style={{ fontSize: 24, textColor: "#ffffff" }}>{String(count())}</text>
  </view>
));

setInterval(() => {
  setCount(count() + 1);
}, 0);
