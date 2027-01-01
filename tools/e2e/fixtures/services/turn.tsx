import { render } from "@scx/solid";

import { file, report, test, testframe } from "./shared.ts";

/**
 * [turn-order] `testframe.hold` keeps the frame thread inside a turn, after its events were read, until the worker has answered what was
 * asked before. So the turn that follows has everything waiting at once.
 */

const seen: string[] = [];

/** An answer and a timer that are both ready in the turn after this one. */
async function answerAndTimer(signal: string): Promise<void> {
  // Later than the time this turn has for its timers, and reached before the next turn begins.
  const due = performance.now() + 1;

  const timer = new Promise<void>((resolve) => {
    setTimeout(() => {
      seen.push("timer");
      resolve();
    }, 1);
  });

  while (performance.now() <= due + 1);

  const answer = test.echo().then(() => seen.push("answer"));

  void test.say(signal);
  await Promise.all([testframe.hold(signal), answer, timer]);
}

async function run(): Promise<void> {
  await answerAndTimer("first");
  report("turn", seen);
  seen.length = 0;

  void test.waitFile(file("pressed"));
  void test.say("pressed");
  void testframe.print("blocked=true");
  await testframe.hold("pressed");
  await answerAndTimer("second");
  report("input", seen);
}

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }} onPress={() => seen.push("press")} />);

void run();
