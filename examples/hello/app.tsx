import { createSignal, render } from "@scx/solid";
import { Pressable, Text, View } from "@scx/primitives";
import * as tok from "@scx/tokens";

/**
 * Rune's examples/hello (the C++ twin is examples/hello/main.cc) in Solid, built from the
 * primitives and the tokens: a centred column with a title and a switch. The starting state comes
 * from `scxLaunch.on` (the host's --scene); the switch flips through its own onPress, the same
 * event path as in the C++ twin.
 */

type Launch = { readonly on: number };

function launchedOn(): boolean {
  // SAFETY: the host sets scxLaunch before it runs this script (engine/scx, JsAppSpec::launch).
  const launch = (globalThis as { scxLaunch?: Launch }).scxLaunch;

  return launch !== undefined && launch.on === 1;
}

const theme = tok.theme.dark;
const [on, setOn] = createSignal(launchedOn());

function App() {
  return (
    <View key="page" style={{ wFull: true, hFull: true, direction: "column", center: true, gap: 16, fill: theme.bg }}>
      <Text key="title" style={{ font: tok.type.title, color: theme.text }}>
        {on() ? "Lights on" : "Lights off"}
      </Text>
      <Pressable
        key="switch"
        style={{ size: [38, 22], radius: 11, fill: on() ? tok.accent.dark : theme.controlOff }}
        onPress={() => setOn(!on())}
      >
        <View key="knob" style={{ size: [18, 18], radius: 9, fill: theme.knob, absolute: [on() ? 18 : 2, 2] }} />
      </Pressable>
    </View>
  );
}

render(() => <App />);
