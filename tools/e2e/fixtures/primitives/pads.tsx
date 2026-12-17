import { createSignal, render } from "@scx/solid";
import { Pressable, Text, View } from "@scx/primitives";

/**
 * Pads for tools/e2e/primitives.test.ts: every Pressable counts its presses in a Text (a number
 * signal, so one text node changes in place). "off" is disabled; "inner" is disabled inside "outer",
 * which listens; "gated" is disabled while "locked" is true, and "unlock" flips that.
 */

const [plain, setPlain] = createSignal(0);
const [off, setOff] = createSignal(0);
const [outer, setOuter] = createSignal(0);
const [gated, setGated] = createSignal(0);
const [locked, setLocked] = createSignal(true);

const pad = { size: [60, 30], fill: "#336699" } as const;

function App() {
  return (
    <View key="page" style={{ wFull: true, hFull: true, fill: "#222222" }}>
      <Pressable key="plain" style={{ ...pad, absolute: [10, 10] }} onPress={() => setPlain(plain() + 1)} />
      <Text key="plain-count" style={{ absolute: [80, 10], color: "#ffffffff" }}>{plain()}</Text>
      <Pressable key="off" disabled style={{ ...pad, absolute: [10, 50] }} onPress={() => setOff(off() + 1)} />
      <Text key="off-count" style={{ absolute: [80, 50], color: "#ffffffff" }}>{off()}</Text>
      <Pressable key="outer" style={{ size: [100, 40], fill: "#664433", absolute: [10, 90] }} onPress={() => setOuter(outer() + 1)}>
        <Pressable key="inner" disabled style={{ size: [40, 20], fill: "#996633", absolute: [10, 10] }} onPress={() => setOuter(outer() + 100)} />
      </Pressable>
      <Text key="outer-count" style={{ absolute: [120, 90], color: "#ffffffff" }}>{outer()}</Text>
      <Pressable key="gated" disabled={locked()} style={{ ...pad, absolute: [10, 140] }} onPress={() => setGated(gated() + 1)} />
      <Text key="gated-count" style={{ absolute: [80, 140], color: "#ffffffff" }}>{gated()}</Text>
      <Pressable key="unlock" style={{ size: [30, 30], fill: "#444444", absolute: [200, 140] }} onPress={() => setLocked(false)} />
    </View>
  );
}

render(() => <App />);
