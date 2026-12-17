import { OpWriter, createSignal, flush, installedHost, render } from "@scx/solid";

/**
 * [rejected-batch] (D-61 Q5): "bad" makes the engine refuse a batch; "touch" is an ordinary Solid write. After the
 * refusal nothing JS writes is applied, and nothing is reported again.
 */

const [touched, setTouched] = createSignal(false);

function writeBadBatch(): void {
  const host = installedHost();

  if (host === undefined) throw new Error("no host");
  const writer = new OpWriter(host);

  writer.insert(1, 0x00ffffff);
  writer.commit();
}

render(() => (
  <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }}>
    <text key="label" style={{ fontSize: 20, textColor: "#ffffff" }}>
      {touched() ? "after" : "before"}
    </text>
    <view
      key="bad"
      style={{ positionType: "absolute", left: 20, top: 100, width: 80, height: 40, fill: "#ef4444" }}
      onPress={writeBadBatch}
    />
    <view
      key="touch"
      style={{ positionType: "absolute", left: 120, top: 100, width: 80, height: 40, fill: "#22c55e" }}
      onPress={() => {
        setTouched(!touched());
        flush();
      }}
    />
  </view>
));
