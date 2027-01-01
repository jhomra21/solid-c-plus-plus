import { render } from "@scx/solid";

import { report, test } from "./shared.ts";

/** [service-slow-thread-end]: a library that a call loaded leaves something on the thread that takes a minute to end. */

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }} />);

void test.leaves(60_000).then(() => report("left", true));
