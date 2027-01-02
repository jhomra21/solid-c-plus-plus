import { render } from "@scx/solid";

import type { Child, Color } from "@scx/solid";

/**
 * examples/paint-lab/main.cc in Solid, for the browser. The host passes the scene's index in PAINT_LAB_SCENES as scxLaunch.scene.
 * Keys, sizes, colors and order equal the C++ scenes exactly: tools/e2e/wasm.test.ts compares the browser's tree and picture
 * with the native example's, byte for byte.
 */

const SCENES = ["border", "radius", "gradient", "shadow", "opacity", "combined", "edges", "alpha", "zero", "zero-ref", "clip", "clip-nested", "clip-transform", "transform"] as const;

const PAGE = "#1b1d22";
const LIGHT = "#e6e6e6";
const BLUE = "#3b82f6";
const RED = "#ff0000";
const GREEN = "#22c55e";
const AMBER = "#f59e0b";
const WHITE = "#ffffff";
const BLACK = "#000000";
const BLACK_SOFT = "#000000b3";
const RED_HALF = "#ff000080";
const BLUE_CLEAR = "#0000ff00";
const PANEL = "#2a2d35";

type Launch = { readonly scene: number };

function launchedScene(): (typeof SCENES)[number] {
  // SAFETY: the host sets scxLaunch before it runs this script (engine/scx, JsAppSpec::launch).
  const launch = (globalThis as { scxLaunch?: Launch }).scxLaunch;

  return SCENES[launch?.scene ?? 0] ?? "border";
}

const FILL = { widthPercent: 100, heightPercent: 100, flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 16 } as const;

function Page(props: { readonly color: Color; readonly children?: Child }) {
  return (
    <view key="page" style={{ ...FILL, fill: props.color }}>
      {props.children}
    </view>
  );
}

function Border() {
  return (
    <Page color={PAGE}>
      <view key="box" style={{ width: 120, height: 120, fill: BLUE, borderWidth: 8, borderColor: RED, radius: 0 }} />
    </Page>
  );
}

function Radius() {
  return (
    <Page color={PAGE}>
      <view key="top" style={{ flexDirection: "row", gap: 16 }}>
        <view key="tl" style={{ width: 64, height: 64, fill: BLUE, radiusTopLeft: 32, radiusTopRight: 0, radiusBottomRight: 0, radiusBottomLeft: 0 }} />
        <view key="tr" style={{ width: 64, height: 64, fill: GREEN, radiusTopLeft: 0, radiusTopRight: 32, radiusBottomRight: 0, radiusBottomLeft: 0 }} />
        <view key="br" style={{ width: 64, height: 64, fill: AMBER, radiusTopLeft: 0, radiusTopRight: 0, radiusBottomRight: 32, radiusBottomLeft: 0 }} />
        <view key="bl" style={{ width: 64, height: 64, fill: RED, radiusTopLeft: 0, radiusTopRight: 0, radiusBottomRight: 0, radiusBottomLeft: 32 }} />
      </view>
      <view key="bottom" style={{ flexDirection: "row", gap: 16 }}>
        <view key="pill" style={{ width: 100, height: 40, fill: BLUE, radius: 1000 }} />
        <view key="mixed" style={{ width: 64, height: 40, fill: GREEN, radius: 8, radiusTopLeft: 20, radiusTopRight: 4, radiusBottomRight: 20, radiusBottomLeft: 4 }} />
        <view key="ring" style={{ width: 40, height: 40, radius: 20, borderWidth: 4, borderColor: AMBER }} />
      </view>
    </Page>
  );
}

function Gradient() {
  return (
    <Page color={PAGE}>
      <view key="top" style={{ flexDirection: "row", gap: 16 }}>
        <view key="across" style={{ width: 130, height: 70, fill: BLUE, gradientTo: RED, gradientAngle: 90, gradientFromStop: 0, gradientToStop: 1, radius: 8 }} />
        <view key="down" style={{ width: 130, height: 70, fill: BLACK, gradientTo: WHITE, gradientAngle: 180, gradientFromStop: 0, gradientToStop: 1, radius: 8 }} />
      </view>
      <view key="bottom" style={{ flexDirection: "row", gap: 16 }}>
        <view key="diagonal" style={{ width: 130, height: 70, fill: GREEN, gradientTo: AMBER, gradientAngle: 135, gradientFromStop: 0, gradientToStop: 1, radius: 8 }} />
        <view key="hard" style={{ width: 130, height: 70, fill: BLUE, gradientTo: RED, gradientAngle: 90, gradientFromStop: 0.5, gradientToStop: 0.5, radius: 8 }} />
      </view>
    </Page>
  );
}

function Shadow() {
  return (
    <Page color={LIGHT}>
      <view key="box" style={{ width: 100, height: 80, fill: WHITE, radius: 12, shadowX: 0, shadowY: 0, shadowBlur: 24, shadowSpread: 0, shadowColor: BLACK }} />
    </Page>
  );
}

function Opacity() {
  return (
    <Page color={LIGHT}>
      <view key="outer" style={{ width: 120, height: 120, fill: BLUE, opacity: 0.5, alignItems: "center", justifyContent: "center" }}>
        <view key="inner" style={{ width: 60, height: 60, fill: RED, opacity: 0.5 }} />
      </view>
    </Page>
  );
}

function Combined() {
  return (
    <Page color={PAGE}>
      <view
        key="card"
        style={{
          width: 220,
          height: 130,
          fill: BLUE,
          gradientTo: GREEN,
          gradientAngle: 135,
          gradientFromStop: 0,
          gradientToStop: 1,
          radiusTopLeft: 24,
          radiusTopRight: 8,
          radiusBottomRight: 24,
          radiusBottomLeft: 8,
          borderWidth: 3,
          borderColor: WHITE,
          shadowX: 0,
          shadowY: 8,
          shadowBlur: 24,
          shadowSpread: 0,
          shadowColor: BLACK_SOFT,
          opacity: 0.9,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <text key="label" style={{ fontSize: 18, fontWeight: 600, lineHeight: 24, textColor: WHITE }}>
          Paint lab
        </text>
      </view>
    </Page>
  );
}

function Edges() {
  return (
    <Page color={LIGHT}>
      <view key="top" style={{ flexDirection: "row", gap: 20 }}>
        <view key="wide" style={{ width: 20, height: 20, fill: BLUE, borderWidth: 30, borderColor: RED }} />
        <view key="circle" style={{ width: 40, height: 40, fill: GREEN, radius: 500 }} />
        <view key="stops" style={{ width: 80, height: 40, fill: BLUE, gradientTo: RED, gradientAngle: 90, gradientFromStop: 0.5, gradientToStop: 0.5 }} />
        <view key="backwards" style={{ width: 60, height: 40, fill: BLUE, gradientTo: RED, gradientAngle: 90, gradientFromStop: 0.8, gradientToStop: 0.2 }} />
      </view>
      <view key="bottom" style={{ flexDirection: "row", gap: 20 }}>
        <view key="hard" style={{ width: 60, height: 40, fill: WHITE, shadowX: 12, shadowY: 12, shadowBlur: 0, shadowSpread: 0, shadowColor: BLACK }} />
      </view>
    </Page>
  );
}

function Alpha() {
  return (
    <Page color={WHITE}>
      <view key="top" style={{ flexDirection: "row", gap: 20 }}>
        <view key="half" style={{ width: 60, height: 60, fill: RED_HALF }} />
        <view key="fade" style={{ width: 120, height: 60, fill: RED, gradientTo: BLUE_CLEAR, gradientAngle: 90, gradientFromStop: 0, gradientToStop: 1 }} />
      </view>
      <view key="dark" style={{ widthPercent: 100, height: 80, flexDirection: "column", alignItems: "center", justifyContent: "center", fill: BLACK }}>
        <view key="edge" style={{ width: 60.5, height: 40.5, fill: WHITE, radius: 10 }} />
      </view>
    </Page>
  );
}

function Zero() {
  return (
    <Page color={LIGHT}>
      <view key="stage" style={{ flexDirection: "row", gap: 20 }}>
        <view key="real" style={{ width: 60, height: 60, fill: BLUE }} />
            <view key="empty" style={{ width: 0, height: 0, fill: RED, borderWidth: 4, borderColor: GREEN, positionType: "absolute", left: 100, top: 10 }} />
            <view
              key="thin"
              style={{ width: 0, height: 40, fill: RED, borderWidth: 4, borderColor: GREEN, shadowX: 4, shadowY: 4, shadowBlur: 8, shadowSpread: 0, shadowColor: BLACK, positionType: "absolute", left: 120, top: 10 }}
            />
            <view key="spent" style={{ width: 20, height: 20, shadowX: 0, shadowY: 0, shadowBlur: 4, shadowSpread: -12, shadowColor: BLACK, positionType: "absolute", left: 140, top: 10 }} />
      </view>
    </Page>
  );
}

function ZeroReference() {
  return (
    <Page color={LIGHT}>
      <view key="stage" style={{ flexDirection: "row", gap: 20 }}>
        <view key="real" style={{ width: 60, height: 60, fill: BLUE }} />
      </view>
    </Page>
  );
}

const AT = (x: number, y: number) => ({ positionType: "absolute", left: x, top: y }) as const;

function Clip() {
  return (
    <Page color={PAGE}>
      <view key="clipbox" style={{ width: 140, height: 100, fill: BLUE, radius: 16, clip: true, ...AT(20, 20) }}>
        <view key="inner" style={{ width: 200, height: 40, fill: RED, ...AT(-30, 10) }} />
        <text key="label" textWrap="none" style={{ fontSize: 18, fontWeight: 600, textColor: WHITE, ...AT(10, 60) }}>
          Clipped text runs past the box
        </text>
      </view>
      <view key="round" style={{ width: 80, height: 80, fill: GREEN, radius: 1000, clip: true, ...AT(200, 20) }}>
        <view key="bar" style={{ width: 120, height: 40, fill: AMBER, ...AT(-20, 20) }} />
      </view>
      <view key="plain" style={{ width: 60, height: 60, fill: BLUE, ...AT(20, 150) }}>
        <view key="spill" style={{ width: 100, height: 20, fill: RED, ...AT(10, 20) }} />
      </view>
    </Page>
  );
}

function ClipNested() {
  return (
    <Page color={PAGE}>
      <view key="outer" style={{ width: 160, height: 120, fill: PANEL, clip: true, ...AT(20, 20) }}>
        <view key="inner" style={{ width: 120, height: 100, fill: GREEN, clip: true, ...AT(100, 10) }}>
          <view key="deep" style={{ width: 60, height: 200, fill: AMBER, ...AT(-20, -20) }} />
        </view>
        <view key="nowhere" style={{ width: 40, height: 40, fill: BLUE, clip: true, ...AT(200, 10) }}>
          <view key="ghost" style={{ width: 40, height: 40, fill: RED, ...AT(0, 0) }} />
        </view>
      </view>
    </Page>
  );
}

function ClipTransform() {
  return (
    <Page color={PAGE}>
      <view key="clipbox" style={{ width: 100, height: 80, fill: PANEL, clip: true, ...AT(30, 40), translateX: 20, translateY: 10, scale: 1.5 }}>
        <view key="stripe" style={{ width: 300, height: 20, fill: BLUE, ...AT(-100, 30) }} />
        <text key="label" textWrap="none" style={{ fontSize: 14, fontWeight: 600, textColor: WHITE, ...AT(5, 5) }}>
          Moved and scaled
        </text>
      </view>
    </Page>
  );
}

function Line(props: { readonly name: string; readonly x: number; readonly flipped: boolean }) {
  const base = { width: 100, height: 30, fontSize: 20, fontWeight: 600, textColor: WHITE, ...AT(props.x, 90) } as const;

  return (
    <text key={props.name} style={props.flipped ? { ...base, scaleX: -1, scaleY: 1 } : base}>
      Flip me
    </text>
  );
}

function Transform() {
  return (
    <Page color={PAGE}>
      <view key="flip" style={{ width: 100, height: 50, fill: BLUE, radiusTopLeft: 20, radiusTopRight: 0, radiusBottomRight: 0, radiusBottomLeft: 0, ...AT(20, 20), scaleX: -1, scaleY: 1 }} />
      <Line name="flipl" x={20} flipped />
      <Line name="flipr" x={180} flipped={false} />
      <view key="zero" style={{ width: 60, height: 40, fill: RED, ...AT(150, 20), scale: 0 }}>
        <view key="zerokid" style={{ width: 20, height: 20, fill: GREEN }} />
      </view>
      <view key="big" style={{ width: 30, height: 30, fill: AMBER, ...AT(230, 20), scale: 2, originX: 0, originY: 0 }} />
      <view key="a1" style={{ width: 30, height: 30, fill: GREEN, ...AT(20, 140) }} />
      <view key="a2" style={{ width: 30, height: 30, fill: RED, ...AT(50, 140) }} />
      <view key="wide" style={{ width: 30, height: 20, fill: BLUE, ...AT(100, 140), scaleX: 2, scaleY: 0.5 }} />
      <view key="moved" style={{ width: 40, height: 40, fill: GREEN, ...AT(180, 140), translateX: 30, translateY: -10 }} />
      <view key="under" style={{ width: 60, height: 40, fill: BLUE, ...AT(20, 190) }} />
      <view key="over" style={{ width: 60, height: 30, fill: RED, ...AT(50, 200) }} />
    </Page>
  );
}

function App() {
  switch (launchedScene()) {
    case "radius":
      return <Radius />;
    case "gradient":
      return <Gradient />;
    case "shadow":
      return <Shadow />;
    case "opacity":
      return <Opacity />;
    case "combined":
      return <Combined />;
    case "edges":
      return <Edges />;
    case "alpha":
      return <Alpha />;
    case "zero":
      return <Zero />;
    case "zero-ref":
      return <ZeroReference />;
    case "clip":
      return <Clip />;
    case "clip-nested":
      return <ClipNested />;
    case "clip-transform":
      return <ClipTransform />;
    case "transform":
      return <Transform />;
    default:
      return <Border />;
  }
}

render(() => <App />);
