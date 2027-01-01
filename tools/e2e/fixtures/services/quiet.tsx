import { createSignal, render } from "@scx/solid";
import type { Color } from "@scx/solid";

import { report, test } from "./shared.ts";

/** [turn-without-frame] and [service-idle]: twenty answers that change nothing, one that changes the page, then nothing. */

const [fill, setFill] = createSignal<Color>("#202428");

async function run(): Promise<void> {
  for (let round = 0; round < 20; round += 1) await test.echo(round);
  await test.echo();
  setFill("#22c55e");
  report("done", true);
}

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: fill() }} />);

void run();
