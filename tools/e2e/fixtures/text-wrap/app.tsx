import { createElement, createMemo, createSignal, For, render, setProp } from "@scx/solid";

import type { Child, Style, TextElementProps } from "@scx/solid";

import { patched } from "./spec.ts";

import type { AppSpec, NodeSpec } from "./spec.ts";

/**
 * A tree from a spec, for tools/e2e/text-wrap.test.ts. `scxDo.next()` takes the next step, which changes props and texts of the nodes that
 * are there, or takes nodes out and puts new ones in. `scxDo.wrong()` writes props that must be refused and logs each message.
 */

// SAFETY: the test puts the spec on scxLaunch before the bundle runs (tools/tear/hosts/native.ts).
const spec = (globalThis as { scxLaunch?: { readonly spec: AppSpec } }).scxLaunch?.spec ?? { root: { type: "view", key: "none" }, steps: [], start: 0 };
const [count, setCount] = createSignal(spec.start);

function attempt(action: () => void): string {
  try {
    action();

    return "";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function wrong(): void {
  const element = createElement("text");

  const messages = {
    onView: attempt(() => createElement("view", { textWrap: "none" })),
    linesOnView: attempt(() => createElement("view", { maxLines: 1 })),
    name: attempt(() => setProp(element, "textWrap", "words", undefined)),
    align: attempt(() => setProp(element, "textAlign", "justify", undefined)),
    negative: attempt(() => setProp(element, "maxLines", -1, undefined)),
    fraction: attempt(() => setProp(element, "maxLines", 1.5, undefined)),
    good: attempt(() => setProp(element, "maxLines", 2, undefined)),
  };

  console.log(JSON.stringify(messages));
}

Object.assign(globalThis, { scxDo: { next: () => setCount((before: number) => before + 1), wrong } });

const NO_TEXT: readonly string[] = [];

/** Without the entries that are null, which a step takes off. */
const present = <From extends object>(from: From | undefined) => Object.fromEntries(Object.entries(from ?? {}).filter(([, value]) => value !== null));

// SAFETY: the result of For is what the JSX of a parent takes as a child.
const asChild = <T,>(value: T): Child => value as Child;

function Node(props: { readonly spec: NodeSpec }) {
  const now = createMemo(() => patched(props.spec, spec.steps, count()));
  // The list of a spec is the same object until a step brings another, so other changes leave the text nodes alone.
  const parts = createMemo(() => now().text ?? NO_TEXT);
  // SAFETY: a spec has schema props only, and `present` takes out the nulls.
  const style = () => present(now().style) as Style;
  // SAFETY: as above.
  const own = () => present(now().props) as TextElementProps;

  return props.spec.type === "text" ? (
    <text key={props.spec.key} style={style()} textWrap={own().textWrap} textAlign={own().textAlign} maxLines={own().maxLines} textOverflow={own().textOverflow} direction={own().direction}>
      {[...parts()]}
    </text>
  ) : (
    <view key={props.spec.key} style={style()}>
      {asChild(
        For({
          get each() {
            return (props.spec.children ?? []).filter((child) => patched(child, spec.steps, count()).gone !== true);
          },
          children: (child: NodeSpec) => <Node spec={child} />,
        }),
      )}
    </view>
  );
}

render(() => <Node spec={spec.root} />);
