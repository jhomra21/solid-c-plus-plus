/**
 * Headless runs of Scx-launch take the answers of its two services from apps/scx-launch/app/services.fixture.json. It must be a file
 * the engine takes, give what the real services give, and have an answer for every app of its own list. Output is kept in
 * artifacts/e2e/launch-headless/.
 */
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runExecutable } from "./examples.ts";
import { BACKENDS } from "./js.ts";
import { appsOf } from "./launch-run.ts";
import { consoleLines, serviceScript } from "./services-run.ts";

import type { Step } from "./fixtures/services/launch.tsx";
import type { End } from "./launch-run.ts";

const FIXTURE = join("apps", "scx-launch", "app", "services.fixture.json");
const IDS = ["calculator", "calendar", "cafe", "code", "terminal", "terminal-two", "removed", "refused", "damaged"];

test.each(BACKENDS.map((backend) => [backend.name, backend] as const))("[launch-fixture] the launcher's fixture answers every call of the two services on %s", async (name, backend) => {
  const folder = join("artifacts", "e2e", "launch-headless", name);
  const bundle = join(folder, "app.js");
  const script = join(folder, "script.json");

  const steps: readonly Step[] = [
    { do: "list" },
    ...IDS.map((id) => ({ do: "open", id }) as const),
    ...["settings", "usage", "apps"].map((file) => ({ do: "storage", method: "read", args: [file] }) as const),
    { do: "storage", method: "write", args: ["settings", "{}"] },
  ];

  mkdirSync(folder, { recursive: true });
  writeFileSync(bundle, `globalThis.scxSteps = ${JSON.stringify(steps)};\n${await serviceScript("launch", folder)}`);
  writeFileSync(script, JSON.stringify([...Array.from({ length: steps.length + 5 }, () => ({ step: "wait", ms: 1 })), { step: "tree", path: join(folder, "tree.json") }]));
  const done = await runExecutable("scx-app", ["--bundle", bundle, "--services", FIXTURE, "--script", script], {}, 60_000, backend);

  expect(done.code, done.stderr).toBe(0);
  const line = consoleLines(done.stderr).find((text) => text.startsWith("ends=")) ?? "ends=[]";
  // SAFETY: the fixture reports one End for each step (launch.tsx).
  const ends = JSON.parse(line.slice("ends=".length)) as readonly End[];

  expect(ends.length, done.stderr).toBe(steps.length);
  expect(appsOf(ends[0]).map((app) => app.id)).toEqual(IDS);
  expect(ends.slice(1).map((end) => end.code)).toEqual([...IDS.slice(0, 6).map(() => undefined), "not_found", "refused", "open_failed", undefined, undefined, undefined, undefined]);
}, 60_000);
