import { eventsView, installedHost, render } from "@scx/solid";

/** [corrupt-cursors]: the first press writes nonsense into the event buffer's header. */

let presses = 0;

function corrupt(): void {
  const host = installedHost();

  if (host === undefined) throw new Error("no host");
  const words = eventsView(host.buffers());

  words[3] = 0x00ffffff;
  words[2] = 7;
}

render(() => (
  <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }}>
    <view
      key="a"
      style={{ positionType: "absolute", left: 20, top: 20, width: 100, height: 60, fill: "#3b82f6" }}
      onPress={() => {
        presses += 1;
        console.log(`a${presses}`);

        if (presses === 1) corrupt();
      }}
    />
  </view>
));
