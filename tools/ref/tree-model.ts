/**
 * What the instances of a frame must be, from the tree dump and the device scale alone: the boxes, shadows and glyph runs in draw
 * order (a node's shadow, its box, its glyphs, then its children). Written from the schema, docs/decisions.md, the engine's READMEs
 * and CSS, never from the code that paints; README.md lists the choices those left open.
 */
import { childFrame, cornersOf, deviceRect, fitRadii, IDENTITY, intersect, mirrored, numberOf, overlaps, scaled, sized, spreadRadii, uniform } from "./tree-geometry.ts";
import type { DumpElement } from "./tree-dump.ts";
import type { Clip, Frame } from "./tree-geometry.ts";
import type { Vec4 } from "./scene.ts";

const f = Math.fround;

export type BoxItem = {
  readonly kind: "shadow" | "box";
  /** The node's place in the tree: child indices from the root, and its type. */
  readonly at: string;
  /** It cannot change a pixel, so paint may leave it out. */
  readonly optional: boolean;
  readonly rect: Vec4;
  readonly radii: Vec4;
  readonly borderWidth: number;
  readonly borderColor: Vec4;
  readonly fill: Vec4;
  readonly gradient: { readonly to: Vec4; readonly line: Vec4 } | undefined;
  readonly opacity: number;
  /** The Gaussian's sigma, a shadow's only. */
  readonly blur: number;
  readonly clip: Clip | undefined;
};

export type TextItem = {
  readonly kind: "text";
  readonly at: string;
  readonly color: Vec4;
  readonly opacity: number;
  readonly clip: Clip | undefined;
  readonly mirrored: readonly [boolean, boolean];
  /** Where the node's glyphs may be: left, top, right, bottom. */
  readonly reach: Vec4;
  readonly glyphs: { readonly least: number; readonly most: number };
};

export type Item = BoxItem | TextItem;

export type Device = { readonly scale: number; readonly width: number; readonly height: number };

type Placed = { readonly node: DumpElement; readonly at: string; readonly frame: Frame; readonly opacity: number; readonly clip: Clip | undefined; readonly device: Device };

const NONE: Vec4 = [0, 0, 0, 0];

/** A shadow's sigma in device pixels is at most this, at any scale. */
const MOST_SIGMA = 500;

function colorOf(node: DumpElement, name: string, otherwise: Vec4): Vec4 {
  const value = node.props[name];

  if (value === undefined) return otherwise;
  const byte = (at: number) => Number.parseInt(String(value).slice(1 + 2 * at, 3 + 2 * at), 16);

  return [byte(0), byte(1), byte(2), byte(3)];
}

/** Outside the clip or the window nothing of it is seen. */
function hidden(rect: Vec4, { clip, device }: Placed): boolean {
  return !overlaps(rect, [0, 0, device.width, device.height]) || (clip !== undefined && !overlaps(rect, clip.rect));
}

/** The line of a CSS angle (0 up, 90 right), carried through the node's scale as the painted picture is. */
function gradientOf(placed: Placed): BoxItem["gradient"] {
  const { node, frame } = placed;

  if (node.props["fill"] === undefined || node.props["gradient_to"] === undefined) return undefined;
  const angle = (numberOf(node, "gradient_angle", 180) * Math.PI) / 180;
  const x = Math.sin(angle) / frame.sx;
  const y = -Math.cos(angle) / frame.sy;
  const length = Math.hypot(x, y);
  const from = numberOf(node, "gradient_from_stop", 0);

  return { to: colorOf(node, "gradient_to", NONE), line: [x / length, y / length, from, Math.max(from, numberOf(node, "gradient_to_stop", 1))] };
}

/** The part of the box that fill_level leaves, from the bottom: what the box and its shadow are drawn from. */
function filledPart({ node }: Placed): Vec4 {
  const height = f(node.rect.height);
  const filled = f(height * numberOf(node, "fill_level", 1));

  return [0, f(height - filled), f(node.rect.width), filled];
}

type Border = { readonly width: number; readonly color: Vec4 };

function borderOf({ node, frame, device }: Placed, [, , width, height]: Vec4): Border {
  const color = colorOf(node, "border_color", NONE);
  const points = color[3] === 0 ? 0 : numberOf(node, "border_width", 0);
  const wide = f(f(points * uniform(frame)) * device.scale);

  return { width: Math.min(wide, width / 2, height / 2), color };
}

/** The node's radii on a box as drawn: scaled by the smaller factor, fitted to the device rect, then mirrored. */
function radiiOn({ node, frame, device }: Placed, [, , width, height]: Vec4): Vec4 {
  return mirrored(fitRadii(scaled(cornersOf(node), f(uniform(frame) * device.scale)), width, height), frame);
}

function boxOf(placed: Placed, rect: Vec4): BoxItem[] {
  const { node, at, opacity, clip } = placed;
  const radii = radiiOn(placed, rect);
  const border = borderOf(placed, rect);
  const fill = colorOf(node, "fill", NONE);
  const gradient = gradientOf(placed);
  const painted = fill[3] > 0 || (gradient?.to[3] ?? 0) > 0 || border.width > 0;

  return [{ kind: "box", at, optional: !painted || hidden(rect, placed), rect, radii, borderWidth: border.width, borderColor: border.color, fill, gradient, opacity, blur: 0, clip }];
}

function shadowOf(placed: Placed, box: Vec4): BoxItem[] {
  const { node, at, frame, opacity, clip, device } = placed;
  const color = colorOf(node, "shadow_color", NONE);

  if (color[3] === 0) return [];
  const length = f(uniform(frame) * device.scale);
  const spread = f(numberOf(node, "shadow_spread", 0) * length);
  const sigma = Math.min(f((numberOf(node, "shadow_blur", 0) / 2) * length), MOST_SIGMA);
  const right = f(f(numberOf(node, "shadow_x", 0) * frame.sx) * device.scale);
  const down = f(f(numberOf(node, "shadow_y", 0) * frame.sy) * device.scale);
  const rect: Vec4 = [f(f(box[0] + right) - spread), f(f(box[1] + down) - spread), f(box[2] + 2 * spread), f(box[3] + 2 * spread)];

  if (!sized(rect)) return [];
  const radii = spreadRadii(radiiOn(placed, box), spread);
  const reach: Vec4 = [rect[0] - 3 * sigma - 1, rect[1] - 3 * sigma - 1, rect[2] + 6 * sigma + 2, rect[3] + 6 * sigma + 2];

  return [{ kind: "shadow", at, optional: hidden(reach, placed), rect, radii, borderWidth: 0, borderColor: NONE, fill: color, gradient: undefined, opacity, blur: sigma, clip }];
}

/** The node's clip: its whole box, rounded by the largest of its fitted radii, inside the clips above it. */
function ownClip(placed: Placed): Clip | undefined {
  const { node, frame, clip, device } = placed;
  const rect = deviceRect(frame, [0, 0, f(node.rect.width), f(node.rect.height)], device.scale);

  return intersect(clip, { rect, radius: Math.max(...radiiOn(placed, rect)) });
}

/** The node's shadow and box; a box that fill_level or its layout leaves with no area draws neither. */
function paintOf(placed: Placed): BoxItem[] {
  const rect = deviceRect(placed.frame, filledPart(placed), placed.device.scale);

  return sized(rect) ? [...shadowOf(placed, rect), ...boxOf(placed, rect)] : [];
}

const textOf = (node: DumpElement): string => node.children.map((child) => (child.type === "text_node" ? child.text : "")).join("");

/** The size paint asks the font for, in device pixels. */
const emOf = ({ node, frame, device }: Placed): number => f(f(numberOf(node, "font_size", 14)) * f(uniform(frame) * device.scale));

/**
 * What whole pixels can move ink by on one axis (engine/text/README.md, engine/tree/README.md): the pen and the glyph's own
 * position are each rounded by up to 0.5 and a bitmap covers whole pixels, 2 in all. A mirrored line is flipped inside the box's
 * rounded edges, each up to 0.5 off.
 */
const rounding = (factor: number): number => (factor < 0 ? 3 : 2);

/** A letter that reads from right to left, or a mark that can turn the text around it. */
const RIGHT_TO_LEFT = /[\u0590-\u08FF\u200F\u202B\u202E\u2067\u2068\uFB1D-\uFDFF\uFE70-\uFEFC]|[\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

/** Hard breaks (UAX #14 classes BK, CR, LF and NL). */
const HARD_BREAK = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/u;

/**
 * The most lines a text can have: one for each hard break and, when it wraps and may not fit its box, one for each character, since a
 * word is broken only between characters.
 */
function mostLines(node: DumpElement, text: string, fits: boolean): number {
  const broken = node.props["text_wrap"] !== "none" && !fits;
  const lines = broken ? [...text].length + 1 : text.split(HARD_BREAK).length;
  const cap = numberOf(node, "max_lines", 0);

  return cap === 0 ? lines : Math.min(lines, cap);
}

/** Lines start at the top left of the box inside its padding, or end at its right, and can be longer than the box on the other side. */
function reachOf(placed: Placed, text: string): Vec4 {
  const { node, frame, device } = placed;
  const [x, y, width, height] = deviceRect(frame, [0, 0, f(node.rect.width), f(node.rect.height)], device.scale);
  const em = emOf(placed);
  // Glyphs are never rendered under 1 px, whatever the size the line is laid out at.
  const ink = Math.max(em, 1);
  const inside = (side: string): number => numberOf(node, `padding_${side}`, numberOf(node, "padding", 0));
  const [left, right] = [inside("left") * Math.abs(frame.sx) * device.scale, inside("right") * Math.abs(frame.sx) * device.scale];
  const longest = ([...text].length + 1) * 2 * em;
  const lines = mostLines(node, text, longest <= width - left - right);
  const below = inside("top") * Math.abs(frame.sy) * device.scale + lines * Math.max(numberOf(node, "line_height", 0) * uniform(frame) * device.scale, 1.25 * em);
  const above = ink * (1 + 0.5 * (text.match(/\p{M}/gu)?.length ?? 0));
  const [sideways, upright] = [rounding(frame.sx), rounding(frame.sy)];
  const turned = RIGHT_TO_LEFT.test(text) || node.props["direction"] === "rtl";
  // How far a line can go past the box: to its right, and to its left when it may read that way.
  const [after, before] = [Math.max(0, left + longest - width), turned ? Math.max(0, right + longest - width) : 0];
  const across: readonly [number, number] = frame.sx < 0 ? [x - after, x + width + before] : [x - before, x + width + after];
  const down: readonly [number, number] = frame.sy < 0 ? [Math.min(y, y + height - below), y + height] : [y, Math.max(y + height, y + below)];

  return [across[0] - ink - sideways, down[0] - above - upright, across[1] + ink + sideways, down[1] + above + upright];
}

/** A text that starts with a letter or a digit, drawn large enough and wholly in view, shows at least that glyph. */
function mustShow(placed: Placed, text: string, color: Vec4): boolean {
  const { node, frame, clip, device } = placed;
  const box = deviceRect(frame, [0, 0, f(node.rect.width), f(node.rect.height)], device.scale);
  const em = numberOf(node, "font_size", 14) * uniform(frame) * device.scale;
  const holds = (outer: Vec4) => box[0] >= outer[0] && box[1] >= outer[1] && box[0] + box[2] <= outer[0] + outer[2] && box[1] + box[3] <= outer[1] + outer[3];
  const inView = holds([0, 0, device.width, device.height]) && (clip === undefined || holds(clip.rect));

  return /^[A-Za-z0-9]/u.test(text) && color[3] > 0 && em >= 8 && box[2] >= em && box[3] >= em && inView;
}

function glyphsOf(placed: Placed, clip: Clip | undefined): TextItem[] {
  const { node, at, frame, opacity } = placed;
  const text = textOf(node);

  // A size that rounds to 0 in the font's 1/64 px units draws no glyphs.
  if (node.type !== "text" || text === "" || Math.round(emOf(placed) * 64) === 0) return [];
  const color = colorOf(node, "text_color", [0, 0, 0, 255]);
  // One glyph at most for each character that is not a space; other scripts can have more glyphs than characters. An ellipsis is one
  // glyph, or three full stops in a face without it.
  const mark = node.props["text_overflow"] === "ellipsis" ? 3 : 0;
  const most = /^[\x20-\x7e]*$/u.test(text) ? text.replaceAll(" ", "").length + mark : Number.POSITIVE_INFINITY;
  const least = mustShow({ ...placed, clip }, text, color) ? 1 : 0;

  return [{ kind: "text", at, color, opacity, clip, mirrored: [frame.sx < 0, frame.sy < 0], reach: reachOf(placed, text), glyphs: { least, most } }];
}

function childrenItems(placed: Placed, clip: Clip | undefined, items: Item[]): void {
  let element = 0;

  for (const child of placed.node.children) {
    if (child.type === "text_node") continue;
    walk({ ...placed, node: child, at: `${placed.at}/${element}`, frame: childFrame(placed.frame, child), clip }, items);
    element += 1;
  }
}

function walk(inherited: Placed, items: Item[]): void {
  const opacity = f(inherited.opacity * numberOf(inherited.node, "opacity", 1));

  // Opacity 0 and a scale of 0 on either axis hide the node and everything under it.
  if (opacity <= 0 || inherited.frame.sx === 0 || inherited.frame.sy === 0) return;
  const placed = { ...inherited, opacity };
  const clips = placed.node.props["clip"] === 1;
  const inside = clips ? ownClip(placed) : placed.clip;

  items.push(...paintOf(placed));

  if (clips && inside === undefined) return;
  items.push(...glyphsOf(placed, inside));
  childrenItems(placed, inside, items);
}

export function expectedItems(root: DumpElement, device: Device): Item[] {
  const items: Item[] = [];

  walk({ node: root, at: "root", frame: childFrame(IDENTITY, root), opacity: 1, clip: undefined, device }, items);

  return items;
}
