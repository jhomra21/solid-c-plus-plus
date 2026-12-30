import { createSignal, render } from "@scx/solid";

/**
 * The reference renderer's atlas cases (tools/e2e/reference.test.ts, rows R13 and R14 of tools/ref/README.md): a line that stays and,
 * after it, a line whose letters all change when the host calls scxApp.change(). No letter is in both lines or in both values, so the
 * change needs new glyphs, and an atlas that holds two of the three sets but not all three is reset while that frame is painted,
 * after the first line's glyphs are already in the scene.
 */

const [line, setLine] = createSignal("GHJKLMN");

render(() => (
  <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#16181d" }}>
    <text key="stays" style={{ positionType: "absolute", left: 10, top: 10, fontSize: 32, textColor: "#ffffff" }}>ABCDEF</text>
    <text key="changes" style={{ positionType: "absolute", left: 10, top: 70, fontSize: 32, textColor: "#e0d0c0" }}>{line()}</text>
  </view>
));

// SAFETY: the host reads scxApp by name (engine/scx, JsApp::call).
(globalThis as { scxApp?: { change(): void } }).scxApp = {
  change: () => {
    setLine("PQRSTUVW");
  },
};
