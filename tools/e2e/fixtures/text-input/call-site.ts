import { createElement, createTextNode, insertNode, render, setProp } from "../../../../packages/solid/src/renderer.ts";

import type { SceneNode } from "../../../../packages/solid/src/shadow-tree.ts";

/** Cases for tools/e2e/text-input.test.ts: each global function runs inside the real engine (scx-js-run) and returns a JSON string. */

function attempt(action: () => void): string {
  try {
    action();

    return "";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

type Mounted = { readonly view: SceneNode; readonly text: SceneNode; readonly input: SceneNode };

/** Mounts a page holding one element of each type, each with a key. */
function mountThree(): Mounted {
  const made: SceneNode[] = [];

  render(() => {
    const page = createElement("view");

    for (const type of ["view", "text", "text_input"]) {
      const element = createElement(type);

      setProp(element, "key", type, undefined);
      insertNode(page, element);
      made.push(element);
    }

    return page;
  });
  const [view, text, input] = made;

  if (view === undefined || text === undefined || input === undefined) throw new Error("render did not run the app");

  return { view, text, input };
}

function wrongType(): string {
  const { view, text, input } = mountThree();

  const messages = {
    directCreate: attempt(() => createElement("view", { multiline: 1 })),
    directUpdate: attempt(() => setProp(view, "value", "x", undefined)),
    directOnInput: attempt(() => setProp(input, "selectable", 1, undefined)),
    styleCreate: attempt(() => setProp(view, "style", { width: 9, caretColor: "#ff0000ff" }, undefined)),
    styleCreateString: attempt(() => setProp(view, "style", { width: 9, fontFamily: "Mono" }, undefined)),
    styleUpdate: "",
  };

  setProp(text, "style", { width: 10, height: 12 }, undefined);
  messages.styleUpdate = attempt(() => setProp(text, "style", { width: 20, placeholderColor: "#ff0000ff" }, undefined));

  return JSON.stringify(messages);
}

function styleOnly(): string {
  const { text, input } = mountThree();

  return JSON.stringify({
    value: attempt(() => setProp(input, "style", { width: 9, value: "x" }, undefined)),
    textWrap: attempt(() => setProp(text, "style", { textWrap: "none" }, undefined)),
    key: attempt(() => setProp(text, "style", { key: "other" }, undefined)),
  });
}

function children(): string {
  const { view, input } = mountThree();

  return JSON.stringify({
    element: attempt(() => insertNode(input, createElement("view"))),
    text: attempt(() => insertNode(input, createTextNode("inside"))),
    moved: attempt(() => insertNode(input, view)),
  });
}

Object.assign(globalThis, { wrongType, styleOnly, children });
