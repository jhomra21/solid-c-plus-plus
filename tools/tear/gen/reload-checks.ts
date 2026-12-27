import { assert } from "@anomaly/tear/mbt";

import type { ReloadKind, ReloadRecord, Seen } from "../hosts/reload-host.ts";

/**
 * The rule of T4 (tools/tear/README.md): after a reload nothing of the old app is left, and a reload that fails leaves the old app as it
 * was. One assertion, `reload-leaves-nothing`; the part that failed is the tag at the start of its message. The rule reads the rig's
 * Seen of one host at a step boundary: the app, its fresh twin (started from the same bytes of B), and the record of the last reload.
 *
 * Ways it can be wrong: the twin is not the same bytes as B (the rig builds both from the same text), or the clocks differ (the rig
 * waits the twin up to the app's clock before both run on).
 */

const RULE = "reload-leaves-nothing";

function fail(tag: string, side: string, message: string): never {
  assert(false, RULE, `[${tag}] [${side}] ${message}`);
  throw new Error("unreachable");
}

function reloaded(side: string, record: ReloadRecord): void {
  if (record.status !== "reloaded") fail("tree-equals-fresh", side, `a ${record.kind} bundle of a valid app B was reported "${record.status}"`);

  if (record.oldLines !== 0) fail("no-old-callbacks", side, `the old app wrote ${record.oldLines} line(s) after the reload, with the clock moved past its timers`);

  if (record.paint === "stale") fail("paint-detached", side, "the frame renderer still keeps the old app's document after the reload (paint: stale)");

  if (record.shots !== null && record.shots.app !== record.shots.twin) fail("paint-detached", side, `the picture of the reloaded app is ${record.shots.app}, the fresh one ${record.shots.twin}`);
}

function failed(side: string, record: ReloadRecord): void {
  if (record.status === "skipped") return;

  // A file that is not there has not changed (engine/scx/README.md row 68); any other bad bundle is tried and the old app kept.
  // "unchanged" or "retry" for those would mean the bundle was never tried, and the checks below would prove nothing.
  const expected = record.kind === "gone" ? "unchanged" : "kept";

  if (record.status !== expected) fail("failed-keeps-a", side, `a ${record.kind} bundle was reported "${record.status}", not "${expected}"`);

  if (record.before.tree !== record.after.tree) fail("failed-keeps-a", side, `the tree changed after a ${record.kind} bundle failed to load`);

  if (record.works !== true) fail("failed-keeps-a", side, `the old app did not run a command after a ${record.kind} bundle failed to load`);

  if (record.before.state.timers !== record.after.state.timers || record.before.state.listeners !== record.after.state.listeners) {
    fail("failed-keeps-a", side, `timers/listeners went from ${record.before.state.timers}/${record.before.state.listeners} to ${record.after.state.timers}/${record.after.state.listeners}`);
  }
}

function checkRecord(side: string, record: ReloadRecord): void {
  if (record.kind === "half" && record.status !== "skipped" && record.bundleBytes !== record.wroteBytes) fail("failed-keeps-a", side, `the child looked at ${record.bundleBytes} bytes of the ${record.wroteBytes} written`);

  if (record.kind === "ok") reloaded(side, record);
  else failed(side, record);
}

function checkTwin(side: string, seen: Seen, twin: NonNullable<Seen["twin"]>): void {
  const own = seen.probe;
  const lines = (log: Seen["view"]["log"]): string => JSON.stringify(log.map((line) => ({ ...line, app: undefined })));
  const counts = (probe: typeof own): string => JSON.stringify([probe.state.timers, probe.state.listeners, probe.state.nodes, probe.state.nextTimer === null]);

  // The events come first: a press the old router kept changes the tree too, and the events name it.
  if (lines(seen.view.log) !== lines(twin.view.log) || seen.view.clock !== twin.view.clock) {
    fail("events-equal-fresh", side, `the log or the clock differs from a fresh run of B:\n  app:  ${lines(seen.view.log).slice(0, 500)} @${seen.view.clock}\n  fresh: ${lines(twin.view.log).slice(0, 500)} @${twin.view.clock}`);
  }

  if (own.tree !== twin.probe.tree) fail("tree-equals-fresh", side, `the tree differs from a fresh run of B:\n  app:  ${own.tree.slice(0, 500)}\n  fresh: ${twin.probe.tree.slice(0, 500)}`);

  if (counts(own) !== counts(twin.probe)) fail("counts-equal-fresh", side, `[timers, listeners, nodes, no timer due] are ${counts(own)}, a fresh run has ${counts(twin.probe)}`);
}

/** The rule on one host's Seen. */
export function checkReload(side: string, seen: Seen): void {
  if (seen.record !== null) checkRecord(side, seen.record);

  if (seen.twin !== null) checkTwin(side, seen, seen.twin);
}

const FAILED_LABEL: Readonly<Record<ReloadKind, string>> = { ok: "reload:ok", syntax: "reload:syntax-error", throw: "reload:top-level-throw", half: "reload:half-written", loop: "reload:loop", gone: "reload:bundle-gone" };

/** The labels the coverage minimums count for a record. */
export function reloadLabels(record: ReloadRecord, inputBefore: boolean): readonly string[] {
  if (record.status === "skipped") return ["reload:skipped"];
  const notReloaded = record.kind === "gone" ? [FAILED_LABEL.gone] : ["reload:failed", FAILED_LABEL[record.kind]];
  const labels = record.status === "reloaded" ? ["reload:ok"] : notReloaded;

  const extra: readonly (readonly [boolean, string])[] = [
    [inputBefore, "reload:input-then-reload"],
    [record.timersAtReload > 0, "reload:timer-live"],
    [record.heldAtReload, "reload:held-across"],
    [record.kind === "half" && record.bundleBytes === record.wroteBytes, "reload:host-saw-partial"],
  ];

  return [...labels, ...extra.flatMap(([on, label]) => (on ? [label] : []))];
}
