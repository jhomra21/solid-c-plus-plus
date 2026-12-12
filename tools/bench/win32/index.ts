import { captureLaunch, capturePresents, presentMonStatus } from "./presentmon.ts";
import { readMachine, runProbe, runSteady } from "./runner.ts";

import type { Platform } from "../platform.ts";

export const win32: Platform = {
  name: "win32",
  systemRoots: [process.env["SystemRoot"] ?? "C:\\Windows"],
  machine: readMachine,
  steady: runSteady,
  probe: runProbe,
  presentMon: presentMonStatus,
  captureLaunch,
  capturePresents,
};
