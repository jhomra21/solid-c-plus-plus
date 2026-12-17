import { render } from "@scx/solid";
import { View } from "@scx/primitives";
import * as tok from "@scx/tokens";

/** The light theme drawn: nothing else in the examples uses it. */
render(() => (
  <View key="page" style={{ wFull: true, hFull: true, direction: "column", fill: tok.theme.light.bg }}>
    <View key="text" style={{ size: [10, 10], fill: tok.theme.light.text }} />
    <View key="off" style={{ size: [10, 10], fill: tok.theme.light.controlOff }} />
    <View key="knob" style={{ size: [10, 10], fill: tok.theme.light.knob }} />
    <View key="accent" style={{ size: [10, 10], fill: tok.accent.light }} />
  </View>
));
