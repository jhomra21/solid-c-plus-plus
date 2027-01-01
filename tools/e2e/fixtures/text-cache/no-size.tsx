import { render } from "@scx/solid";

/**
 * Texts whose size on screen rounds to nothing: a scale that squashes one axis leaves the text almost none. The "Wg" comes first,
 * so the face already has a size when theirs is asked for (tools/e2e/text-cache.test.ts).
 */

const WHITE = "#ffffff";

render(() => (
  <view style={{ widthPercent: 100, heightPercent: 100, fill: "#16181d" }}>
    <text style={{ positionType: "absolute", left: 20, top: 160, fontSize: 16, textColor: WHITE }}>Wg</text>
    <text style={{ positionType: "absolute", left: 20, top: 20, width: 200, height: 20, fontSize: 16, scaleY: 0.0001, textColor: WHITE }}>squashed flat Wg</text>
    <text style={{ positionType: "absolute", left: 20, top: 80, width: 200, height: 20, fontSize: 16, scaleX: 0.0001, textColor: WHITE }}>squashed thin Wg</text>
  </view>
));

// SAFETY: the host reads scxApp by name (engine/scx, JsApp::call).
(globalThis as { scxApp?: { update(): void } }).scxApp = { update() {} };
