import { render } from "@scx/solid";

/**
 * The culling scene of tools/e2e/text-cache.test.ts, for a 320x200 window. Every case puts a node's own box off the window
 * while something it owns, or something drawn from it, is on it. Culling by the node's own box alone would lose each of them:
 *
 *  - a-*: the parent is off the window to the left and its child is translated into view (translateX on the child).
 *  - b-*: the parent starts off the window to the right and its own translateX brings it into view.
 *  - c-*: a 4x4 parent off the window with a child that overflows its rect into view.
 *  - d-*: a parent below the window with a negative translateY.
 *  - e-*: 32 point text cut by each edge of the window.
 *  - f-*: a line much wider than its 10 point column, whose column is off the window but whose ink is not.
 */

const WHITE = "#ffffff";

function App() {
  return (
    <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#16181d" }}>
      <view key="a-parent" style={{ positionType: "absolute", left: -300, top: 5, width: 100, height: 20, fill: "#3b82f6" }}>
        <view key="a-child" style={{ positionType: "absolute", left: 0, top: 0, width: 30, height: 20, fill: "#ef4444", translateX: 420 }} />
      </view>
      <view key="b-parent" style={{ positionType: "absolute", left: 400, top: 30, width: 60, height: 20, fill: "#f97316", translateX: -330 }} />
      <view key="c-parent" style={{ positionType: "absolute", left: -10, top: 60, width: 4, height: 4, fill: "#eab308" }}>
        <view key="c-child" style={{ positionType: "absolute", left: 20, top: 0, width: 60, height: 20, fill: "#22c55e" }} />
      </view>
      <view key="d-parent" style={{ positionType: "absolute", left: 250, top: 400, width: 40, height: 30, fill: "#8b5cf6", translateY: -330 }} />
      <text key="e-left" style={{ positionType: "absolute", left: -14, top: 90, fontSize: 32, textColor: WHITE }}>Wg</text>
      <text key="e-right" style={{ positionType: "absolute", left: 300, top: 90, fontSize: 32, textColor: WHITE }}>Wg</text>
      <text key="e-top" style={{ positionType: "absolute", left: 180, top: -16, fontSize: 32, textColor: WHITE }}>Wg</text>
      <text key="e-bottom" style={{ positionType: "absolute", left: 180, top: 185, fontSize: 32, textColor: WHITE }}>Wg</text>
      <text key="f-narrow" textWrap="none" style={{ positionType: "absolute", left: -60, top: 150, width: 10, fontSize: 20, textColor: WHITE }}>Wide line of text here</text>
    </view>
  );
}

render(() => <App />);

// SAFETY: the host reads scxApp by name (engine/scx, JsApp::call).
(globalThis as { scxApp?: { update(): void } }).scxApp = { update() {} };
