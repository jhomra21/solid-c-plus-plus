import { createSignal, flush, render } from "@scx/solid";

/** [handler-destroys]: a handler removes its own node, and a second record for it is already waiting. */

const [shown, setShown] = createSignal(true);

render(() => (
  <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }}>
    {shown() ? (
      <view
        key="a"
        style={{ positionType: "absolute", left: 20, top: 20, width: 100, height: 60, fill: "#3b82f6" }}
        onPress={() => {
          console.log("a");
          setShown(false);
          flush();
        }}
      />
    ) : null}
  </view>
));
