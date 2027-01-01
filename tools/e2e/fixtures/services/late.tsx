import { render } from "@scx/solid";

import { outcome, report, test, testframe } from "./shared.ts";

/** [service-late-answer]: one call is cancelled while it runs, and answers all the same. */

async function run(): Promise<void> {
  const call = test.hold("late", "running");

  // A call that had not started would be taken back and answer nothing.
  await testframe.hold("running");
  call.cancel();
  report("code", await outcome(call));
  await testframe.say("late");
  report("next", await outcome(test.echo()));
}

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }} />);

void run();
