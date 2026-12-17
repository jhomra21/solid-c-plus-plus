import { createSignal, flush, render } from "@scx/solid";

/** [real-click]: a pad that flips its state through onPress, with no scxApp call. */

const [on, setOn] = createSignal(false);

render(() => (
  <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }}>
    <view
      key="pad"
      style={{ positionType: "absolute", left: 100, top: 80, width: 200, height: 120, fill: on() ? "#22c55e" : "#3b82f6" }}
      onPress={() => {
        setOn(!on());
        flush();
        console.log(`state=${on() ? "on" : "off"}`);
      }}
    />
  </view>
));
