import { render } from "@scx/solid";
import { Text, View } from "@scx/primitives";

/**
 * The Solid twin of examples/shorthand-lab/main.cc: the same elements, written as TS styles. The
 * styles are typed out here (not read from the table), so the comparison with the C++ lab, whose
 * cases.h is generated from the table's examples, checks the TS expansion independently.
 * scxLaunch.scene: 0 all, 1 "size" then "width", 2 "width" then "size", 3 the props of text.
 */

function launchedScene(): number {
  // SAFETY: the host sets scxLaunch before it runs this script (engine/scx, JsAppSpec::launch).
  const launch = (globalThis as { scxLaunch?: { readonly scene: number } }).scxLaunch;

  return launch === undefined ? 0 : launch.scene;
}

function All() {
  return (
    <View key="page" style={{ direction: "column" }}>
      <View key="size" style={{ size: [38, 22] }} />
      <View key="w_full" style={{ wFull: true }} />
      <View key="h_full" style={{ hFull: true }} />
      <View key="radii" style={{ radii: [20, 4, 20, 4] }} />
      <View key="border" style={{ border: [3, "#ff0000ff"] }} />
      <View key="gradient" style={{ gradient: ["#0000ffff", 90, 0.25, 0.75] }} />
      <View key="shadow" style={{ shadow: [2, 4, 8, 1, "#000000b3"] }} />
      <View key="translate" style={{ translate: [6, -4] }} />
      <View key="scale_xy" style={{ scaleXy: [-1, 0.5] }} />
      <View key="origin" style={{ origin: [0, 1] }} />
      <View key="grow" style={{ grow: 2 }} />
      <View key="align" style={{ align: "flex_end" }} />
      <View key="justify" style={{ justify: "space_between" }} />
      <View key="direction" style={{ direction: "row" }} />
      <View key="center" style={{ center: true }} />
      <View key="absolute" style={{ absolute: [18, 2] }} />
      <View key="color" style={{ color: "#eff0f2ff" }} />
      <View key="font" style={{ font: { size: 13, weight: 600, lineHeight: 16.25 } }} />
    </View>
  );
}

function Order(props: { shorthandFirst: boolean }) {
  return (
    <View key="page" style={{ direction: "column" }}>
      <View key="box" style={props.shorthandFirst ? { size: [38, 22], width: 50 } : { width: 50, size: [38, 22] }} />
    </View>
  );
}

const WORDS = "The quick brown fox jumps over the lazy dog";

function Texts() {
  return (
    <View key="page" style={{ direction: "column", width: 120 }}>
      <Text key="wrap" wrap="wrap">{WORDS}</Text>
      <Text key="none" wrap="none">{WORDS}</Text>
      <Text key="start" align="start">{WORDS}</Text>
      <Text key="end" align="end">{WORDS}</Text>
      <Text key="left" align="left">{WORDS}</Text>
      <Text key="right" align="right">{WORDS}</Text>
      <Text key="center" align="center">{WORDS}</Text>
      <Text key="lines" maxLines={2}>{WORDS}</Text>
      <Text key="clip" maxLines={1} overflow="clip">{WORDS}</Text>
      <Text key="ellipsis" maxLines={2} overflow="ellipsis">{WORDS}</Text>
      <Text key="auto" direction="auto">{WORDS}</Text>
      <Text key="ltr" direction="ltr">{WORDS}</Text>
      <Text key="rtl" direction="rtl">{WORDS}</Text>
    </View>
  );
}

function App() {
  const scene = launchedScene();

  if (scene === 3) return <Texts />;

  return scene === 0 ? <All /> : <Order shorthandFirst={scene === 1} />;
}

render(() => <App />);
