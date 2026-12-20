import { render } from "@scx/solid";
import { Pressable, Text, View } from "@scx/primitives";

import type { Style } from "@scx/solid";

import { childrenOf } from "../gen/spec.ts";
import type { AppSpec } from "../gen/spec.ts";

/**
 * The one app every generated case runs (tools/tear, T1): it reads its spec from `scxLaunch.spec` and builds the tree with the
 * primitives, one entry of the spec to one primitive. It holds no logic of its own, so a tree that is wrong is the engine's or the
 * package's doing. gen/print-app.ts writes the same spec as an ordinary app.tsx.
 */

type Launch = { readonly spec?: AppSpec };

function launchedSpec(): AppSpec {
  // SAFETY: the host sets scxLaunch before it runs this script (tools/tear/hosts), and the spec in it is a JSON AppSpec.
  const launch = (globalThis as { scxLaunch?: Launch }).scxLaunch;

  if (launch?.spec === undefined) throw new Error("gen-app: scxLaunch.spec is missing");

  return launch.spec;
}

function Entry(props: { readonly spec: AppSpec; readonly index: number }) {
  const node = props.spec.nodes[props.index];

  if (node === undefined) throw new Error(`gen-app: no node ${props.index}`);
  // SAFETY: a style entry is a prop or shorthand name with the value an app would write; props.ts checks it where it is set.
  const style = Object.fromEntries(node.style.map((entry) => [entry.key, entry.value])) as Style;
  // Read inside the parent's JSX, so a parent is made before its children, as a printed app's template makes them.
  const children = () => childrenOf(props.spec, props.index).map((child) => <Entry spec={props.spec} index={child} />);

  if (node.kind === "Text") {
    return (
      <Text key={node.key} style={style}>
        {node.text}
      </Text>
    );
  }

  return node.kind === "View" ? (
    <View key={node.key} style={style}>
      {children()}
    </View>
  ) : (
    <Pressable key={node.key} style={style}>
      {children()}
    </Pressable>
  );
}

render(() => <Entry spec={launchedSpec()} index={0} />);
