import { render, OpWriter, installedHost } from "@scx/solid";

/**
 * A fixture app for tools/e2e/*-solid.test.ts: it draws a fixed scene, then fails on purpose when the
 * host calls scxApp.update() (hello-solid) or scxApp.toggle() (rune-hello-solid).
 */

render(() => (
    <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#336699", padding: 20 }}>
      <text key="label" style={{ fontSize: 24, textColor: "#ffffff" }}>before</text>
    </view>
));

/** Writes an INSERT of an id that was never created, then commits: the decoder must refuse the batch. */
function writeBadBatch(): void {
  const host = installedHost();

  if (host === undefined) throw new Error("no host");
  const writer = new OpWriter(host);

  writer.insert(1, 0x00ffffff);
  writer.commit();
}

// SAFETY: the host reads scxApp by name (engine/js-app, JsApp::call).
(globalThis as { scxApp?: { update(): void; toggle(): void } }).scxApp = { update: writeBadBatch, toggle: writeBadBatch };
