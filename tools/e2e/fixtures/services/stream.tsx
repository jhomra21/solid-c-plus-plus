import { createSignal, render } from "@scx/solid";
import type { Color } from "@scx/solid";

import { test } from "./shared.ts";

/** [service-wake-after-close]: there are always answers on their way, so some are when the window closes. */

const [fill, setFill] = createSignal<Color>("#202428");

async function ask(): Promise<void> {
  for (let round = 0; ; round += 1) {
    await test.echo(round);
    setFill(round % 2 === 0 ? "#3b82f6" : "#202428");
  }
}

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: fill() }} />);

for (let lane = 0; lane < 50; lane += 1) void ask().catch(() => undefined);
