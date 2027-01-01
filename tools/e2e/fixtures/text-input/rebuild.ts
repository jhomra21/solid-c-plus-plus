import { PROPS } from "../../../../schema/generated/schema.ts";
import { createElement, createTextNode, insertNode, render, setProp } from "../../../../packages/solid/src/renderer.ts";
import { IGNORED_PROPS } from "../../phase3-ignored.ts";

import type { SceneNode } from "../../../../packages/solid/src/shadow-tree.ts";
import type { Dump } from "../../examples.ts";

/**
 * Builds a C++ scene again from its --tree dump, through the Solid renderer. With `ignored`, every element also gets every
 * still-ignored prop its type takes, and the page gets an absolute text_input, so the props only it takes are written too.
 */

/** The golden scenes load Inter SemiBold only, so every text is drawn with it; scx-app also has Regular. */
const SCENE_FACE_WEIGHT = 600;

const camel = (name: string): string => name.replaceAll(/_([a-z])/gu, (_match, letter: string) => letter.toUpperCase());

function writeProps(element: SceneNode, type: string, base: Record<string, string | number>, ignored: boolean): void {
  const style = { ...base };
  const direct: (readonly [string, string | number])[] = [];

  for (const [name, value] of ignored ? IGNORED_PROPS : []) {
    const info = PROPS.find((entry) => entry.name === name);

    if (info === undefined) throw new Error(`${name} is not a prop`);

    if (info.on?.includes(type) === false) continue;

    if (info.element === true) direct.push([name, value]);
    else style[name] = value;
  }

  setProp(element, "style", style, undefined);

  for (const [name, value] of direct) setProp(element, name, value, undefined);
}

function build(node: Dump, ignored: boolean): SceneNode {
  if (node.type === "text_node") return createTextNode(node.text ?? "");
  const element = createElement(node.type);

  if (node.key !== null && node.key !== undefined) setProp(element, "key", node.key, undefined);
  const style = Object.fromEntries(Object.entries(node.props ?? {}).map(([name, value]) => [camel(name), value]));

  if (node.type === "text") style["fontWeight"] = SCENE_FACE_WEIGHT;
  writeProps(element, node.type, style, ignored);

  for (const child of node.children ?? []) insertNode(element, build(child, ignored));

  return element;
}

export function rebuild(root: Dump, ignored: boolean): void {
  const [page, ...others] = root.children ?? [];

  if (page === undefined || others.length > 0) throw new Error("a golden scene has one page under the root");

  render(() => {
    const built = build(page, ignored);

    if (ignored) {
      const input = createElement("text_input");

      writeProps(input, "text_input", { positionType: "absolute" }, true);
      insertNode(built, input);
    }

    return built;
  });
}
