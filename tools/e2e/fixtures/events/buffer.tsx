import { render } from "@scx/solid";

/** [buffer-full]: a node that counts its presses, and another that reports the count. */

let presses = 0;

render(() => (
  <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }}>
    <view
      key="counter"
      style={{ positionType: "absolute", left: 20, top: 20, width: 100, height: 60, fill: "#3b82f6" }}
      onPress={() => {
        presses += 1;
      }}
    />
    <view
      key="report"
      style={{ positionType: "absolute", left: 140, top: 20, width: 100, height: 60, fill: "#22c55e" }}
      onPress={() => console.log(`presses=${presses}`)}
    />
  </view>
));
