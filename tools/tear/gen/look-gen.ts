import { gen } from "@anomaly/tear/pbt";

import type { Gen } from "@anomaly/tear/pbt";

import type { AppSpec, NodeSpec, StyleEntry } from "./spec.ts";
import type { Json } from "./values.ts";

/**
 * Look apps: one to five placed boxes and texts, each with one paint state (a border, a gradient, a blurred shadow, a rounded clip,
 * mirrored text) over colors that are opaque or not. The general app generator draws a single prop at a time, and a border or a
 * shadow needs two or three, so in its apps those formulas are almost never drawn. Every choice shrinks toward the plain box.
 */

type Style = Readonly<Record<string, Json>>;

const COLORS = gen.constantFrom("#d03030", "#30a040", "#3050d0", "#c0a020", "#f0f0f0", "#d0303080", "#30a04040", "#f0f0f0c0");

const entries = (style: Style): StyleEntry[] => Object.entries(style).map(([key, value]) => ({ key, value }));

function paintState(): Gen<Style> {
  const border = gen.record({ borderWidth: gen.int({ min: 1, max: 8 }), borderColor: COLORS });
  const gradient = gen.record({ gradientTo: COLORS, gradientAngle: gen.constantFrom(90, 180, 135, 30), gradientFromStop: gen.constantFrom(0, 0.5), gradientToStop: gen.constantFrom(1, 0.5) });
  const shadow = gen.record({ shadowY: gen.int({ min: 0, max: 8 }), shadowBlur: gen.int({ min: 1, max: 24 }), shadowColor: gen.constantFrom("#000000", "#000000a0", "#f0f0f080") });
  // A square clip is what the clip rectangle alone would give; only a radius shows its corner formula.
  const clip = gen.record({ clip: gen.constant(true), radius: gen.constantFrom(8, 16, 24) });

  return gen.frequency<Style>([
    [1, gen.constant<Style>({})],
    [3, border],
    [3, gradient],
    [3, shadow],
    [3, clip],
  ]);
}

type Raw = { readonly text: boolean; readonly inside: boolean; readonly place: Style; readonly color: string; readonly state: Style; readonly radius: number; readonly opacity: number; readonly mirrored: boolean };

function rawNode(): Gen<Raw> {
  return gen.record({
    text: gen.bool(),
    inside: gen.bool(),
    place: gen.record({ left: gen.int({ min: -8, max: 200 }), top: gen.int({ min: -8, max: 140 }), width: gen.int({ min: 20, max: 140 }), height: gen.int({ min: 14, max: 80 }) }),
    color: COLORS,
    state: paintState(),
    radius: gen.constantFrom(0, 6, 14),
    opacity: gen.constantFrom(1, 1, 0.5, 0.85),
    mirrored: gen.bool(),
  });
}

/** A text's own look is its color, its opacity and whether it is mirrored; the paint state belongs to boxes. */
function textNode(parent: number, { place, color, opacity, mirrored }: Raw): NodeSpec {
  const plain = entries({ positionType: "absolute", left: place["left"] ?? 0, top: place["top"] ?? 0, textColor: color, opacity });
  const style = mirrored ? [...plain, { key: "scaleX", value: -1 }] : plain;

  return { parent, kind: "Text", text: "Wide Mg 0123", style };
}

function boxNode(parent: number, { place, color, state, radius, opacity }: Raw): NodeSpec {
  return { parent, kind: "View", style: entries({ positionType: "absolute", ...place, fill: color, radius, opacity, ...state }) };
}

/** Brings a child's corner to within its parent, a little past the left and top edges, so a clip has something to cut. */
function within(raw: Raw, parent: Style): Raw {
  const inside = (value: Json | undefined, size: Json | undefined) => (Math.abs(Number(value ?? 0)) % Math.max(1, Number(size ?? 1))) - 8;

  return { ...raw, place: { ...raw.place, left: inside(raw.place["left"], parent["width"]), top: inside(raw.place["top"], parent["height"]) } };
}

/** A node goes inside the last box when it asks to or that box clips, else under the root; a text holds no child. */
function compose(raws: readonly Raw[]): AppSpec {
  const nodes: NodeSpec[] = [{ parent: -1, kind: "View", style: entries({ fill: "#101418", width: 320, height: 200 }) }];
  let box = 0;
  let holder: Raw | undefined;

  for (const each of raws) {
    const inside = holder !== undefined && (each.inside || holder.state["clip"] === true);
    const raw = inside && holder !== undefined ? within(each, holder.place) : each;
    const parent = inside ? box : 0;

    if (!raw.text) {
      box = nodes.length;
      holder = raw;
    }

    nodes.push(raw.text ? textNode(parent, raw) : boxNode(parent, raw));
  }

  return { nodes };
}

export function lookAppGen(): Gen<AppSpec> {
  return gen.array(rawNode(), { minLength: 1, maxLength: 5 }).map(compose);
}
