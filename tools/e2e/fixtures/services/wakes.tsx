import { createSignal, render } from "@scx/solid";
import type { Color } from "@scx/solid";

import { file, report, test } from "./shared.ts";

/** [service-wakes] answers that nothing but the worker's wake can bring: the app has no timer. */

const [fill, setFill] = createSignal<Color>("#202428");
const early = test.echo("early");

// Gives the worker time to finish before there is a window. The case holds without it, but then says less.
for (const end = performance.now() + 100; performance.now() < end; );

async function run(): Promise<void> {
  report("early", await early);

  for (let round = 0; round < 200; round += 1) {
    await test.echo(round);
    setFill(round % 2 === 0 ? "#3b82f6" : "#202428");
  }

  report("drawing", true);
  report("asleep", await test.waitFile(file("asleep")));
  report("hidden", await test.waitFile(file("hidden")));
}

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: fill() }} />);

void run();
