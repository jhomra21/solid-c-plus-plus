import { readMachine, runLaunch, runPixels, runProbe, runSteady } from "./runner.ts";

import type { Platform } from "../platform.ts";

const NO_PRESENTMON = { available: false, reason: "PresentMon is Windows only; macOS launch time is the pixel-sampled launch" } as const;

export const darwin: Platform = {
  name: "darwin",
  systemRoots: ["/System/", "/usr/lib/", "/Library/Apple/"],
  machine: readMachine,
  steady: runSteady,
  probe: runProbe,
  pixelLaunch: runPixels,
  presentMon: async () => NO_PRESENTMON,
  captureLaunch: runLaunch,
  capturePresents: runLaunch,
};
