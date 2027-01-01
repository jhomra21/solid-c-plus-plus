import { render } from "@scx/solid";

import { file, report, test } from "./shared.ts";

/** [service-reload] the script that replaces the first one, and stays when the third one fails. */

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#3b82f6" }} />);

void test.echo("for the second").then((answer) => report("second", answer));

void test.waitFile(file("second")).then(() => report("second-answered", true));
