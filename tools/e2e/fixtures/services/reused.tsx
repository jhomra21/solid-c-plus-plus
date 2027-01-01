import { installedHost, render } from "@scx/solid";

import { report } from "./shared.ts";

/** [service-id-reused]: what the host says to an id that is not larger than the last one. Headless, so nothing runs. */

function taken(id: number): string {
  const host = installedHost();

  if (host === undefined) return "no host";

  try {
    return String(host.serviceCall(id, "test", "echo", "[1]"));
  } catch (error) {
    return error instanceof TypeError ? "TypeError" : String(error);
  }
}

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }} />);

const first = taken(7);

installedHost()?.serviceCancel(7);

report("taken", [first, taken(7), taken(6), taken(8)]);
