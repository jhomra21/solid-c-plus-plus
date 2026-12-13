import { bindLive, render } from "@scx/solid";

/**
 * The live-slot scene of tools/e2e/clip-transform.test.ts, for a 320x200 window. Each live binding is slot * 0 + a number, so
 * the value is fixed, but the engine treats it as a live one (the node is walked every frame, not bounded by its parent):
 *
 *  - mover: 200 points left of the clip box, brought in by a live translateX of 230.
 *  - edge: half of it past the clip box's right edge; a live translateX of 0 keeps it live.
 *  - label: a long line of text that runs past the clip box.
 *  - scaler: a 20 point box in a clip, grown to 60 points by a live scale of 3, which the clip cuts.
 *  - far: a static subtree far off the window, so culling has something to skip whole.
 */
function App() {
  return (
    <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#16181d" }}>
      <view key="clipbox" style={{ positionType: "absolute", left: 20, top: 20, width: 100, height: 60, fill: "#2a2d35", clip: true }}>
        <view key="mover" ref={(node) => bindLive(node, "translateX", 1, 0, 230)} style={{ positionType: "absolute", left: -200, top: 0, width: 40, height: 40, fill: "#ef4444" }} />
        <view key="edge" ref={(node) => bindLive(node, "translateX", 2, 0, 0)} style={{ positionType: "absolute", left: 60, top: 30, width: 80, height: 30, fill: "#22c55e" }} />
        <text key="label" style={{ positionType: "absolute", left: 5, top: 2, fontSize: 14, fontWeight: 600, textColor: "#ffffff" }}>
          Live clipped text runs past the box
        </text>
      </view>
      <view key="clip2" style={{ positionType: "absolute", left: 160, top: 20, width: 60, height: 60, fill: "#2a2d35", clip: true }}>
        <view key="scaler" ref={(node) => bindLive(node, "scale", 3, 0, 3)} style={{ positionType: "absolute", left: 10, top: 10, width: 20, height: 20, fill: "#3b82f6" }} />
      </view>
      <view key="far" style={{ positionType: "absolute", left: 900, top: 100, width: 50, height: 50, fill: "#8b5cf6" }}>
        <view key="far-kid" style={{ positionType: "absolute", left: 0, top: 0, width: 20, height: 20, fill: "#ef4444" }} />
      </view>
    </view>
  );
}

render(() => <App />);

// SAFETY: the host reads scxApp by name (engine/js-app, JsApp::call).
(globalThis as { scxApp?: { update(): void } }).scxApp = { update() {} };
