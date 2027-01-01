import { render } from "@scx/solid";

import { outcome, report, test, testframe } from "./shared.ts";

/** [service-answer-in-time]: an answer is there before the frame thread looks, and by then the call's one second is over. */

async function run(): Promise<void> {
  const call = outcome(test.hold("now"));

  // The service thread answers, lets the call's time pass, and only then lets the frame thread go on.
  void test.sleep(1200);
  void test.say("late");
  void testframe.say("now");
  void testframe.hold("late");
  report("code", await call);
}

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }} />);

void run();
