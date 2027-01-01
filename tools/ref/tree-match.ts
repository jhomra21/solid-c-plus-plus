/**
 * Pairs the instances of a scene file, in draw order, with what the model expects of the tree, and says the first thing that does
 * not pair. A box or shadow is one instance; a text takes a run of glyphs of any length its characters allow, and every split
 * between two texts is tried. Every instance must be taken.
 */
import type { BoxInstance, GlyphInstance, RefScene, Vec4 } from "./scene.ts";
import type { BoxItem, Item, TextItem } from "./tree-model.ts";

const SHADOW = 1;
const GRADIENT = 2;
const CLIP = 4;

/** Device pixels (and texels). */
const NEAR = 1e-3;

/** Opacity, gradient direction and stops, which have no unit. */
const RATIO = 1e-5;

/** A field that differs: its name, what it must be and what it is. */
type Difference = { readonly field: string; readonly want: string; readonly got: string };

// Written as "not within" so that a NaN differs.
const far = (want: number, got: number, by: number) => !(Math.abs(want - got) <= by);

function numbers(field: string, want: readonly number[], got: readonly number[], by: number): Difference[] {
  return want.some((value, at) => far(value, got[at] ?? Number.NaN, by)) ? [{ field, want: want.join(", "), got: got.join(", ") }] : [];
}

function exact(field: string, want: string | number | boolean, got: string | number | boolean): Difference[] {
  return want === got ? [] : [{ field, want: String(want), got: String(got) }];
}

const color = (field: string, want: Vec4, got: Vec4) => exact(field, want.join(", "), got.join(", "));

function clipDifferences(clip: BoxItem["clip"], instance: BoxInstance | GlyphInstance): Difference[] {
  const clipped = (instance.flags & CLIP) !== 0;

  if (clip === undefined || !clipped) return exact("clipped", clip !== undefined, clipped);

  return [...numbers("clip", clip.rect, instance.clip, NEAR), ...numbers("clip_radius", [clip.radius], [instance.clip_radius], NEAR)];
}

function gradientDifferences({ gradient }: BoxItem, instance: BoxInstance): Difference[] {
  const drawn = (instance.flags & GRADIENT) !== 0;

  if (gradient === undefined || !drawn) return exact("gradient", gradient !== undefined, drawn);

  return [...numbers("gradient", gradient.line, instance.gradient, RATIO), ...color("fill_to", gradient.to, instance.fill_to)];
}

function boxDifferences(item: BoxItem, instance: BoxInstance): Difference[] {
  const shadow = item.kind === "shadow";

  return [
    ...exact("shadow", shadow, (instance.flags & SHADOW) !== 0),
    ...numbers("rect", item.rect, instance.rect, NEAR),
    ...numbers("radii", item.radii, instance.radii, NEAR),
    ...numbers("border_width", [item.borderWidth], [instance.border_width], NEAR),
    ...numbers("opacity", [item.opacity], [instance.opacity], RATIO),
    ...(shadow ? numbers("blur", [item.blur], [instance.blur], NEAR) : []),
    ...color("fill", item.fill, instance.fill),
    ...(item.borderWidth > 0 ? color("border_color", item.borderColor, instance.border_color) : []),
    ...gradientDifferences(item, instance),
    ...clipDifferences(item.clip, instance),
  ];
}

function glyphPlace({ reach, mirrored }: TextItem, { rect, uv }: GlyphInstance, side: number): Difference[] {
  const [x, y, width, height] = rect;
  const whole = rect.every((value) => !far(Math.round(value), value, NEAR)) && width >= 1 && height >= 1;
  const texels = [(mirrored[0] ? -1 : 1) * width, (mirrored[1] ? -1 : 1) * height];
  const inside = x >= reach[0] && y >= reach[1] && x + width <= reach[2] && y + height <= reach[3];

  return [
    ...exact("on whole pixels", true, whole),
    ...numbers("texel size", texels, [uv[2] * side, uv[3] * side], NEAR),
    ...(inside ? [] : [{ field: "reach", want: `inside ${reach.join(", ")}`, got: rect.join(", ") }]),
  ];
}

function glyphDifferences(item: TextItem, instance: GlyphInstance, side: number): Difference[] {
  return [
    ...color("color", item.color, instance.color),
    ...numbers("opacity", [item.opacity], [instance.opacity], RATIO),
    ...exact("flags", 0, instance.flags & (SHADOW | GRADIENT)),
    ...glyphPlace(item, instance, side),
    ...clipDifferences(item.clip, instance),
  ];
}

/** What draw `at` differs in from the item; undefined when it is of the other kind or there is no such draw. */
function differences(scene: RefScene, item: Item, at: number): Difference[] | undefined {
  const draw = scene.order[at];

  if (draw === undefined || draw.glyph !== (item.kind === "text")) return undefined;

  if (item.kind === "text") {
    const instance = scene.glyphs[draw.index];

    return instance === undefined ? undefined : glyphDifferences(item, instance, scene.atlas.side);
  }

  const instance = scene.rects[draw.index];

  return instance === undefined ? undefined : boxDifferences(item, instance);
}

const fits = (scene: RefScene, item: Item, at: number) => differences(scene, item, at)?.length === 0;

/** The draw positions that can follow `item` when it starts at `from`. */
function takenFrom(scene: RefScene, item: Item, from: number): number[] {
  if (item.kind !== "text") return [...(item.optional ? [from] : []), ...(fits(scene, item, from) ? [from + 1] : [])];
  const { least, most } = item.glyphs;
  const ends = least === 0 ? [from] : [];

  for (let count = 1; count <= most && fits(scene, item, from + count - 1); count += 1) {
    if (count >= least) ends.push(from + count);
  }

  return ends;
}

const name = (item: Item) => `${item.at} ${item.kind}`;

function drawnAs(scene: RefScene, at: number): string {
  const draw = scene.order[at];

  if (draw === undefined) return "nothing";
  const instance = (draw.glyph ? scene.glyphs : scene.rects)[draw.index];

  return `draw ${at}, a ${draw.glyph ? "glyph" : "box"} at ${instance?.rect.join(", ") ?? "?"}`;
}

/** The first differing field of draw `at`, and whether a later draw is the one the item describes. */
function wrongField(scene: RefScene, item: Item, at: number): string {
  const [first] = differences(scene, item, at) ?? [];

  if (first === undefined) return `${name(item)}: missing or out of order, found ${drawnAs(scene, at)}`;
  const later = scene.order.findIndex((_draw, other) => other > at && fits(scene, item, other));
  const hint = later === -1 ? "" : `; draw ${later} fits, so this one may be extra or out of order`;

  return `${name(item)}: ${first.field} must be ${first.want}, is ${first.got} (draw ${at}${hint})`;
}

/** Why the item cannot start at draw `at`: a later item that fits there tells a missing instance from a wrong number. */
function whyStuck(scene: RefScene, items: readonly Item[], index: number, at: number): string {
  const item = items[index];

  if (item === undefined) return `an instance nothing in the tree asks for: ${drawnAs(scene, at)} comes after the last node`;

  if (scene.order[at] === undefined) return `${name(item)}: missing, the scene ends before it`;

  if (items.slice(index + 1).some((later) => fits(scene, later, at))) return `${name(item)}: missing or out of order, ${drawnAs(scene, at)} belongs to a later node`;

  return wrongField(scene, item, at);
}

export type Matched = {
  /** The first thing that does not pair, or undefined. */
  readonly problem: string | undefined;
  readonly boxes: number;
  readonly shadows: number;
  readonly glyphs: number;
};

export function matchScene(scene: RefScene, items: readonly Item[]): Matched {
  let starts = new Set([0]);
  let index = 0;

  // An item that no start can pass ends the walk; the furthest start reached is where to look.
  for (const item of items) {
    const next = new Set([...starts].flatMap((from) => takenFrom(scene, item, from)));

    if (next.size === 0) break;
    starts = next;
    index += 1;
  }

  const paired = index === items.length && starts.has(scene.order.length);
  const shadows = scene.rects.filter((box) => (box.flags & SHADOW) !== 0).length;

  return {
    problem: paired ? undefined : whyStuck(scene, items, index, Math.max(...starts)),
    boxes: scene.rects.length - shadows,
    shadows,
    glyphs: scene.glyphs.length,
  };
}
