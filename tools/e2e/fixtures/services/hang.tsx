import { render } from "@scx/solid";

import { report, test } from "./shared.ts";

/** [service-hung-exit]: a call that never returns. */

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }} />);

void test.hang();

report("hanging", true);
