import { createSignal, flush, pressCount, render } from "@scx/solid";

/** [listen-drift]: b has a handler only while "a" has armed it; the table and the LISTEN mask must agree. */

const [armed, setArmed] = createSignal(false);

render(() => (
  <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }}>
    <view
      key="a"
      style={{ positionType: "absolute", left: 20, top: 20, width: 100, height: 60, fill: "#3b82f6" }}
      onPress={() => {
        setArmed(!armed());
        flush();
        console.log(`armed=${armed()} handlers=${pressCount()}`);
      }}
    />
    <view
      key="b"
      style={{ positionType: "absolute", left: 140, top: 20, width: 100, height: 60, fill: "#22c55e" }}
      onPress={armed() ? () => console.log("b") : undefined}
    />
  </view>
));
