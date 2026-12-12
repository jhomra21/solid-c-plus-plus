import { render } from "@scx/solid";

import { Arrangement } from "./arrangement.tsx";
import { ClipList } from "./clip-list.tsx";
import { launch } from "./config.ts";
import { MeterModel } from "./meters.ts";
import { Tracks, levelSetters } from "./tracks.tsx";

/**
 * examples/stress-daw: 30 tracks with stereo meters, a horizontally scrolling arrangement of
 * 2,000 clips with a playhead, and a vertically scrolling list of 10,000 rows, in a 1440x900
 * window. The panes are absolutely placed and the later ones cover what the earlier ones spill
 * over, because the engine does not clip yet.
 *
 * The host drives it through scxApp: meters() (signal variant only, once per frame), and stall()
 * (the stall test). The playhead and both scroll offsets are live slots in both variants, written
 * by C++ like the audio host's meters and transport would be, so the only per-frame JS work in
 * the signal variant is the 60 meter signals, and in the live-slot variant there is none.
 */

function App() {
  return (
    <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#0b0c0e" }}>
      <Arrangement />
      <ClipList />
      <Tracks />
      <view
        key="header"
        style={{ positionType: "absolute", left: 0, top: 0, widthPercent: 100, height: 40, fill: "#1f2937", justifyContent: "center", paddingLeft: 16 }}
      >
        <text style={{ fontSize: 14, fontWeight: 600, textColor: "#f3f4f6" }}>scx stress-daw</text>
      </view>
    </view>
  );
}

render(() => <App />);

const model = new MeterModel(launch().seed);

type StressApp = { meters(): void; stall(): number };

const app: StressApp = {
  /** One frame of signal-driven meters: 60 signal writes. */
  meters() {
    const levels = model.step();

    for (const [slot, level] of levels.entries()) levelSetters[slot]?.(level);
  },
  /** The stall test: blocks the thread in a busy loop for scxLaunch.stallMs milliseconds. */
  stall() {
    const end = Date.now() + launch().stallMs + 1;
    let spins = 0;

    while (Date.now() < end) spins += 1;

    return spins;
  },
};

// SAFETY: scxApp is a global this script owns; the host reads it by name (engine/js-app, JsApp::call).
(globalThis as { scxApp?: StressApp }).scxApp = app;
