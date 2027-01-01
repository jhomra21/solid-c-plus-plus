import { render } from "@scx/solid";

import { file, report, test } from "./shared.ts";

/** [service-idle] the last call ends while the window is hidden. */

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }} />);

report("waiting", true);

void test.waitFile(file("hidden")).then(() => report("answered", true));
