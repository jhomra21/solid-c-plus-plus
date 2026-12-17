import { createSignal, render } from "@scx/solid";

/**
 * A fixture for tools/e2e/shorthands.test.ts: a tap on "btn" moves "box" to the next style of the
 * list. The trace of each tap shows what the diff writes: a shorthand that goes away unsets the
 * props it set and the next expansion does not.
 */

const STYLES = [
  { size: [38, 22], center: true },
  { width: 38, center: false },
  { width: 38, center: true },
  { width: 50, wFull: true },
  { wFull: true, width: 50 },
] as const;

const [step, setStep] = createSignal(0);

render(() => (
  <view key="page" style={{ direction: "column", fill: "#222222", wFull: true, hFull: true }}>
    <view key="box" style={STYLES[step()]} />
    <view key="btn" style={{ size: [50, 50], absolute: [100, 100], fill: "#444444" }} onPress={() => setStep(step() + 1)} />
  </view>
));
