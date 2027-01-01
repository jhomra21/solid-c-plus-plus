import { render } from "@scx/solid";

import { file, test } from "./shared.ts";

/** [service-exit-writes] and [service-every-exit]: a write that waits behind a slow call when the window closes. */

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }} />);

void test.sleep(400).catch(() => undefined);

void test.append(file("saved.txt"), "saved").catch(() => undefined);
