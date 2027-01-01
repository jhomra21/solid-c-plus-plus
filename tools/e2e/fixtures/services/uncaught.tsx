import { render } from "@scx/solid";

import { report, test } from "./shared.ts";

/** [service-uncaught]: a failure that the app does not catch, and then one that it does. */

async function run(): Promise<void> {
  await test.echo();
  void test.fails("nobody-catches", "a failure of the service's own");
  await test.echo();
  await test.throws().catch(() => undefined);
  report("done", true);
}

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }} />);

void run();
