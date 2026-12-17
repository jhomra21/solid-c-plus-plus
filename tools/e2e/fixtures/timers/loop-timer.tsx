import { render } from "@scx/solid";

/** Draws a box, then a timer at 100 ms never returns: the dev watchdog must end it and the box must stay. */

render(() => <view key="box" style={{ widthPercent: 100, heightPercent: 100, fill: "#336699" }} />);

setTimeout(() => {
  for (;;) {
    // loops until the watchdog ends it
  }
}, 100);
