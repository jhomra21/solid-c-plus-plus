import { render } from "@scx/solid";

import { outcome, report, test } from "./shared.ts";

/** What a --services file must do as the bridge does: [service-fixture-full] and [service-short-escapes]. */

/** 1,000,000 bytes of JSON with the short escapes, and three times as many without them. */
const ESCAPES = "\b\t\n\f\r".repeat(100_000);

async function run(): Promise<void> {
  const answers = Array.from({ length: 17 }, () => outcome(test.bytes(1024 * 1024)));
  const escapes = outcome(test.echo(ESCAPES));

  report("answers", await Promise.all(answers));
  await escapes;
  report("escapes", await outcome(test.echo(ESCAPES)));
}

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }} />);

void run();
