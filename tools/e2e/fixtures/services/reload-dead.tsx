import { render } from "@scx/solid";

import { report, test } from "./shared.ts";

/** [service-reload] a script that calls a service and then fails to load. */

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#ef4444" }} />);

void test.echo("dead").then(() => report("dead-answered", true), () => report("dead-answered", false));

throw new Error("fails on purpose");
