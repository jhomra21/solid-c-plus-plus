import { createSignal, flush, render } from "@scx/solid";

/** [stale-node]: a handler swaps its own node for another one, then the swap is undone by the new node. */

const [first, setFirst] = createSignal(true);
const BOX = { positionType: "absolute", left: 20, top: 20, width: 100, height: 60, fill: "#3b82f6" } as const;

render(() => (
  <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }}>
    {first() ? (
      <view
        key="a"
        style={BOX}
        onPress={() => {
          console.log("a");
          setFirst(false);
          flush();
        }}
      />
    ) : (
      <view
        key="c"
        style={BOX}
        onPress={() => {
          console.log("c");
          setFirst(true);
          flush();
        }}
      />
    )}
  </view>
));
