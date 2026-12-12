import { createSignal, render } from "@scx/solid";

import type { Color } from "@scx/solid";

/**
 * hello-tree (examples/hello-tree/scene.cc) in Solid: the same header, three cards and badge, with
 * the same keys, sizes and colors, so the two trees can be compared node for node. The badge is the
 * reactive part: the host calls scxApp.update() between frames and its label and fill change.
 */

const PAGE_BACKGROUND = "#16181d";

type CardProps = { key: string; label: string; fill: Color; radius: number };

function Card(props: CardProps) {
  return (
    <view key={props.key} style={{ width: 180, height: 200, fill: props.fill, radius: props.radius, padding: 12 }}>
      <text style={{ fontSize: 18, textColor: "#ffffff" }}>{props.label}</text>
    </view>
  );
}

const [updates, setUpdates] = createSignal(0);

function Badge() {
  return (
    <view
      key="badge"
      style={{
        width: 56,
        height: 28,
        fill: updates() === 0 ? "#ef4444" : "#8b5cf6",
        radius: 14,
        positionType: "absolute",
        left: 150,
        top: 100,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <text style={{ fontSize: 14, textColor: "#ffffff" }}>{updates() === 0 ? "NEW" : `x${updates()}`}</text>
    </view>
  );
}

function App() {
  return (
    <view key="page" style={{ widthPercent: 100, heightPercent: 100, flexDirection: "column" }}>
      <view key="header" style={{ height: 56, flexDirection: "row", padding: 16, fill: "#1f2937" }}>
        <text style={{ fontSize: 22, textColor: "#ffffff" }}>scx hello-tree</text>
      </view>
      <view key="cards" style={{ flexDirection: "row", gap: 16, padding: 16 }}>
        <Card key="card-blue" label="Blue" fill="#3b82f6" radius={8} />
        <Card key="card-green" label="Green" fill="#22c55e" radius={32} />
        <Card key="card-orange" label="Orange" fill="#f97316" radius={0} />
      </view>
      <Badge />
    </view>
  );
}

render(() => <App />);

/** What the host calls between frames; it needs no timer and no input. */
// SAFETY: scxApp is a global this script owns; the host reads it by name (engine/js-app, JsApp::call).
(globalThis as { scxApp?: { update(): void } }).scxApp = {
  update() {
    setUpdates(updates() + 1);
  },
};

export { PAGE_BACKGROUND };
