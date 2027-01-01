import { createSignal, render } from "@scx/solid";

import { report, test } from "./shared.ts";

/** One call whose answer, or the code of its failure, is the label: for runs without a worker. */

const [label, setLabel] = createSignal("asked");

render(() => (
  <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }}>
    <text key="label" style={{ fontSize: 20, textColor: "#ffffff" }}>{label()}</text>
  </view>
));

function show(text: string): void {
  setLabel(text);
  report("label", text);
}

test.echo("hello").then((answer) => show(JSON.stringify(answer)), (error) => show(error.code));

report("asked", true);
