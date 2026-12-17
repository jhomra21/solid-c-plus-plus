import { createSignal, render } from "@scx/solid";
import { Pressable, Text, View } from "@scx/primitives";

/** A Pressable whose handler throws, and a second one that still works afterwards. */

const [count, setCount] = createSignal(0);

render(() => (
  <View key="page" style={{ wFull: true, hFull: true, fill: "#222222" }}>
    <Pressable
      key="bad"
      style={{ size: [60, 30], fill: "#993333", absolute: [10, 10] }}
      onPress={() => {
        throw new Error("press failed on purpose");
      }}
    />
    <Pressable key="good" style={{ size: [60, 30], fill: "#339933", absolute: [10, 60] }} onPress={() => setCount(count() + 1)} />
    <Text key="count" style={{ absolute: [100, 60], color: "#ffffffff" }}>{count()}</Text>
  </View>
));
