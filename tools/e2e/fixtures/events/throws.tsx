import { render } from "@scx/solid";

/** [handler-throws]: the first of three records throws; the other two still run. */

let calls = 0;

render(() => (
  <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }}>
    <view
      key="a"
      style={{ positionType: "absolute", left: 20, top: 20, width: 100, height: 60, fill: "#3b82f6" }}
      onPress={() => {
        calls += 1;
        console.log(`h${calls}`);

        if (calls === 1) throw new Error("handler failed on purpose");
      }}
    />
  </view>
));
