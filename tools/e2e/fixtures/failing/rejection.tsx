import { render } from "@scx/solid";

/**
 * A fixture app for tools/e2e/*-solid.test.ts: it draws a fixed scene, then fails on purpose when the
 * host calls scxApp.update() (hello-solid) or scxApp.toggle() (rune-hello-solid).
 */

render(() => (
    <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#336699", padding: 20 }}>
      <text key="label" style={{ fontSize: 24, textColor: "#ffffff" }}>before</text>
    </view>
));

function rejectLater(): void {
  void Promise.reject(new Error("a promise nobody handles"));
}

// SAFETY: the host reads scxApp by name (engine/js-app, JsApp::call).
(globalThis as { scxApp?: { update(): void; toggle(): void } }).scxApp = { update: rejectLater, toggle: rejectLater };
