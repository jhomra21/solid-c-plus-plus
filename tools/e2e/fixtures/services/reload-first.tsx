import { render } from "@scx/solid";

import { file, report, test } from "./shared.ts";

/** [service-reload] the script that is replaced: its call waits, and must not reach the script after it, which uses the same ids. */

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }} />);

void test.waitFile(file("first")).then(() => report("first-answered", true), () => report("first-answered", false));

report("first", true);
