import { createSignal, render } from "@scx/solid";

/**
 * Rune's examples/hello (the C++ twin is examples/hello/main.cc) in Solid: a centred column
 * with a title and a switch. The colors are the 8-bit sRGB values Rune resolves its tokens to.
 * The host passes the starting state as `scxLaunch.on` and flips it by calling `scxApp.toggle()`.
 */

const BACKGROUND = "#121314";
const TEXT = "#eff0f2";
const CONTROL_OFF = "#ffffff16";
const KNOB = "#fafafa";
const ACCENT = "#4392f7";

type Launch = { readonly on: number };

function launchedOn(): boolean {
  // SAFETY: the host sets scxLaunch before it runs this script (engine/scx, JsAppSpec::launch).
  const launch = (globalThis as { scxLaunch?: Launch }).scxLaunch;

  return launch !== undefined && launch.on === 1;
}

const [on, setOn] = createSignal(launchedOn());

function App() {
  return (
    <view
      key="page"
      style={{
        widthPercent: 100,
        heightPercent: 100,
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
        fill: BACKGROUND,
      }}
    >
      <text key="title" style={{ fontSize: 13, fontWeight: 600, lineHeight: 16.25, textColor: TEXT }}>
        {on() ? "Lights on" : "Lights off"}
      </text>
      <view
        key="switch"
        style={{ width: 38, height: 22, radius: 11, fill: on() ? ACCENT : CONTROL_OFF }}
        onPress={() => setOn(!on())}
      >
        <view
          key="knob"
          style={{ width: 18, height: 18, radius: 9, fill: KNOB, positionType: "absolute", left: on() ? 18 : 2, top: 2 }}
        />
      </view>
    </view>
  );
}

render(() => <App />);

// SAFETY: scxApp is a global this script owns; the host reads it by name (engine/scx, JsApp::call).
(globalThis as { scxApp?: { toggle(): void } }).scxApp = {
  toggle() {
    setOn(!on());
  },
};
