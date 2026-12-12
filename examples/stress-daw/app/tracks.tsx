import { bindLive, createSignal } from "@scx/solid";

import { LANE_HEIGHT, TRACKS, TRACKS_WIDTH, launch } from "./config.ts";

/** The setter of each bar's level signal, by slot. Empty in the live-slot variant. */
export const levelSetters: ((level: number) => void)[] = [];

const BAR_FILL = "#34d399";

type BarProps = { name: string; slot: number };

/**
 * One meter bar. With signals, JS writes its level every frame (a Solid update and one SET_F32 op);
 * with live slots it is bound once and C++ writes the slot, so JS has nothing to do per frame.
 */
function Bar(props: BarProps) {
  if (launch().live === 1) {
    return (
      <view
        key={props.name}
        style={{ width: 8, height: 20, fill: BAR_FILL, radius: 1 }}
        ref={(node) => bindLive(node, "fillLevel", props.slot)}
      />
    );
  }

  const [level, setLevel] = createSignal(0);

  levelSetters[props.slot] = setLevel;

  return <view key={props.name} style={{ width: 8, height: 20, fill: BAR_FILL, radius: 1, fillLevel: level() }} />;
}

function Meter(props: { track: number }) {
  return (
    <view key={`meter-${props.track}`} style={{ flexDirection: "row", gap: 2, fill: "#0b0c0e" }}>
      <Bar name={`meter-${props.track}-l`} slot={props.track * 2} />
      <Bar name={`meter-${props.track}-r`} slot={props.track * 2 + 1} />
    </view>
  );
}

const TRACK_NUMBERS = Array.from({ length: TRACKS }, (_unused, index) => index);

export function Tracks() {
  return (
    <view
      key="tracks"
      style={{ positionType: "absolute", left: 0, top: 40, width: TRACKS_WIDTH, height: 860, fill: "#16181d" }}
    >
      {TRACK_NUMBERS.map((track) => (
        <view
          key={`track-${track}`}
          style={{ height: LANE_HEIGHT, flexDirection: "row", alignItems: "center", paddingLeft: 8, gap: 8 }}
        >
          <text style={{ fontSize: 11, textColor: "#9ca3af", width: 110 }}>{`Track ${track + 1}`}</text>
          <Meter track={track} />
        </view>
      ))}
    </view>
  );
}
