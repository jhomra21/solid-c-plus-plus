import { createSignal, render } from "@scx/solid";

/**
 * The scene file's cases (tools/e2e/drive.test.ts [scene-...]): a shadow and a box with a distinct value in every prop under a
 * rounded clip, two glyphs, and a swatch beside them that scxApp.toggle() recolors. The swatch comes last and overlaps nothing, so
 * a batched draw order moves it before the glyphs and the tree order keeps it after them.
 */

const [late, setLate] = createSignal(false);

render(() => (
  <view key="root" style={{ widthPercent: 100, heightPercent: 100 }}>
    <view key="clipper" style={{ positionType: "absolute", left: 10, top: 20, width: 200, height: 120, radius: 14, clip: true }}>
      <view
        key="box"
        style={{
          positionType: "absolute", left: 12, top: 8, width: 150, height: 90,
          radiusTopLeft: 3, radiusTopRight: 5, radiusBottomRight: 7, radiusBottomLeft: 9,
          fill: "#102030c0", gradientTo: "#a1b2c3d4", gradientAngle: 90, gradientFromStop: 0.25, gradientToStop: 0.75,
          borderWidth: 2, borderColor: "#40506070", opacity: 0.5,
          shadowX: 4, shadowY: 6, shadowBlur: 10, shadowSpread: 1, shadowColor: "#0a141e80",
        }}
      />
      <text key="label" style={{ positionType: "absolute", left: 20, top: 30, fontSize: 16, lineHeight: 20, textColor: "#e0d0c0b0", opacity: 0.75 }}>
        Ag
      </text>
    </view>
    <view key="swatch" style={{ positionType: "absolute", left: 240, top: 20, width: 40, height: 40, fill: late() ? "#cc3377" : "#3377cc" }} />
  </view>
));

// SAFETY: the host reads scxApp by name (engine/scx, JsApp::call).
(globalThis as { scxApp?: { toggle(): void } }).scxApp = {
  toggle: () => {
    setLate(true);
  },
};
