import { render, setProp } from "@scx/solid";
import type { SceneNode } from "@scx/solid";

/**
 * [prop-checks]: values the engine's decoder would refuse (out of range, the wrong kind) throw at the call that sets
 * them, with the prop's name, and never reach a batch. A handler per value logs what was thrown.
 */

let box: SceneNode | undefined;

function attempt(label: string, set: (node: SceneNode) => void): () => void {
  return () => {
    try {
      if (box === undefined) throw new Error("no box");
      set(box);
      console.log(`${label}: accepted`);
    } catch (failure) {
      console.log(`${label}: ${failure instanceof Error ? `${failure.constructor.name} ${failure.message}` : String(failure)}`);
    }
  };
}

// SAFETY: a number where the types want a string is the case under test: an app that ignores the types.
const sevenForText = 7 as never;

const at = (left: number) => ({ positionType: "absolute", left, top: 100, width: 36, height: 40, fill: "#22c55e" }) as const;

render(() => (
  <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }}>
    <view
      key="box"
      ref={(node) => {
        box = node;
      }}
      style={{ positionType: "absolute", left: 0, top: 0, width: 50, height: 50, fill: "#3b82f6" }}
    />
    <view key="negative" style={at(0)} onPress={attempt("negative", (node) => setProp(node, "style", { width: -5 }))} />
    <view key="above-max" style={at(40)} onPress={attempt("above-max", (node) => setProp(node, "style", { width: 50, opacity: 2 }))} />
    <view key="string" style={at(80)} onPress={attempt("string", (node) => setProp(node, "style", { width: "60" }))} />
    <view key="nan" style={at(120)} onPress={attempt("nan", (node) => setProp(node, "style", { width: Number.NaN }))} />
    <view key="color" style={at(160)} onPress={attempt("color", (node) => setProp(node, "style", { fill: 12.5 }))} />
    <view key="enum" style={at(200)} onPress={attempt("enum", (node) => setProp(node, "style", { flexDirection: "sideways" }))} />
    <view key="key" style={at(240)} onPress={attempt("key", (node) => setProp(node, "key", sevenForText))} />
    <view key="fine" style={at(280)} onPress={attempt("fine", (node) => setProp(node, "style", { width: 60 }))} />
  </view>
));
