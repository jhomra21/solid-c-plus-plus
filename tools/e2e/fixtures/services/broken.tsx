import { OpWriter, installedHost, render } from "@scx/solid";

import { file, report, test } from "./shared.ts";

/** [service-broken] (D-61 Q5): the engine refuses a batch while one call waits; after that no answer and no new call goes through. */

function writeBadBatch(): void {
  const host = installedHost();

  if (host === undefined) throw new Error("no host");
  const writer = new OpWriter(host);

  writer.insert(1, 0x00ffffff);
  writer.commit();
  // Applies it now, so the calls below come after the refusal.
  host.measure(1);
  report("refused", host.serviceCall(1_000_000, "test", "echo", "[1]"));

}

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }} />);

void test.waitFile(file("go")).then(() => report("answered", true));

setTimeout(writeBadBatch, 0);
