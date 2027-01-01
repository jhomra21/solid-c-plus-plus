import { createSignal, flush, render } from "@scx/solid";
import type { Color } from "@scx/solid";

import { file, report, test } from "./shared.ts";

/** [service-does-not-block] a call waits for a file while timers and presses change the page. */

const [fill, setFill] = createSignal<Color>("#202428");
let ticks = 0;

function tick(): void {
  ticks += 1;
  setFill(ticks % 2 === 0 ? "#202428" : "#3b82f6");

  if (ticks < 10) setTimeout(tick, 0);
  else report("ticks", ticks);
}

render(() => (
  <view
    key="page"
    style={{ widthPercent: 100, heightPercent: 100, fill: fill() }}
    onPress={() => {
      setFill("#22c55e");
      flush();
      report("pressed", true);
    }}
  />
));

void test.waitFile(file("go")).then((answer) => report("answered", answer));

setTimeout(tick, 0);
