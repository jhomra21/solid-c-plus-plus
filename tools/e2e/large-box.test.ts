/**
 * End-to-end test of the edges of very large boxes: an edge on the screen has the same coverage whatever the size of its box. The
 * failure list is in engine/gpu/README.md ("Edges of very large boxes").
 *
 * One picture holds five strips side by side, one for each length (120, 2,000, 20,000, 100,000 and 300,000 device pixels). They end at the
 * same place on the screen: the near end (top, left) or the far end (bottom, right, with the rest of the strip off the screen). Every
 * pixel around the end is compared with a value worked out here from the strip's position and colors in 64-bit arithmetic, and
 * with the same pixel of the shortest strip.
 *
 *  [sides]     a plain box (rows 1 to 3)
 *  [flip]      a plain box mirrored on both axes, whose far edge is the one its transform holds (row 2)
 *  [border]    a border inside the edge (row 4)
 *  [corner]    rounded corners, with a border (row 4)
 *  [shadow]    a blurred shadow (row 4)
 *  [clip]      a rounded clip over a box, and over text (row 4)
 *  [gradient]  a gradient whose stops are both on the screen (row 7)
 *  [level]     the top of a fill that covers half of a box twice as long, the middle of which is on the screen (row 2)
 *
 * The app is the generated-app bundle (tools/tear/app/gen-app.tsx) on scx-app --drive. The numbers go to artifacts/e2e/large-box/.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { genAppBundle } from "../tear/hosts/bundle.ts";
import { openNative } from "../tear/hosts/native.ts";
import { SCENARIOS } from "./examples.ts";
import { DEFAULT_BACKEND } from "./js.ts";
import { encodePng, pixelAt } from "./png.ts";

import type { AppSpec, NodeSpec, StyleEntry } from "../tear/gen/spec.ts";
import type { Json } from "../tear/gen/values.ts";
import type { Scenario } from "./examples.ts";
import type { Image, Pixel } from "./png.ts";

const TIMEOUT_MS = 120_000;
const ARTIFACT_DIR = join("artifacts", "e2e", "large-box");
const VIEWPORT = { width: 320, height: 320 } as const;
const LENGTHS = [120, 2000, 20_000, 100_000, 300_000] as const;
const SCALES = [1, 1.5] as const;

/** Strips are this wide and this far apart, in points: five fit in 320 pixels at scale 1.5. */
const STRIP = 32;
const PITCH = 40;
const MARGIN = 4;

/** Pixels compared on each side of the end, and past the strip's own sides. */
const REACH = 24;
const BESIDE = 3;

type Axis = "x" | "y";

type End = "near" | "far";

type Rgb = readonly [number, number, number];

/** Where a strip's ends and sides are, in device pixels. */
type Strip = { readonly start: number; readonly finish: number; readonly left: number; readonly right: number };

type Case = {
  readonly name: string;
  /** Levels a channel may be from the arithmetic: 0 for a straight edge at a chosen position, 1 where a value can round either way. */
  readonly tolerance: number;
  readonly nodes: (place: Place) => readonly NodeSpec[];
  readonly color: (along: number, across: number, strip: Strip, scale: number) => Rgb;
};

/** A strip in points, and the axis it is long on. */
type Place = { readonly axis: Axis; readonly start: number; readonly length: number; readonly side: number };

const SIDES: readonly { readonly name: string; readonly axis: Axis; readonly end: End }[] = [
  { name: "top", axis: "y", end: "near" },
  { name: "bottom", axis: "y", end: "far" },
  { name: "left", axis: "x", end: "near" },
  { name: "right", axis: "x", end: "far" },
];

/** What was measured, for the artifact: side, scale, case and adapter, then the end's pixel for each length. */
const measured: Record<string, { readonly expected: number; readonly byLength: Record<string, number> }> = {};

mkdirSync(ARTIFACT_DIR, { recursive: true });

function entries(style: Readonly<Record<string, Json>>): StyleEntry[] {
  return Object.entries(style).map(([key, value]) => ({ key, value }));
}

/** An absolute box that is `length` long on the axis and `breadth` wide across it. */
function box(place: { readonly axis: Axis; readonly start: number; readonly length: number; readonly side: number; readonly breadth: number }, style: Readonly<Record<string, Json>>): StyleEntry[] {
  const { axis, start, length, side, breadth } = place;
  const rect = axis === "y" ? { left: side, top: start, width: breadth, height: length } : { left: start, top: side, width: length, height: breadth };

  return entries({ positionType: "absolute", ...rect, ...style });
}

function strip(place: Place, style: Readonly<Record<string, Json>>): NodeSpec {
  return { parent: 0, kind: "View", style: box({ ...place, breadth: STRIP }, style) };
}

function coverage(distance: number): number {
  return Math.min(Math.max(0.5 - distance, 0), 1);
}

/** Signed distance from a point to a rounded box, side by side: no center, so no large numbers cancel. */
function distance(along: number, across: number, at: Strip, radius: number): number {
  const outside = [Math.max(at.start - along, along - at.finish) + radius, Math.max(at.left - across, across - at.right) + radius] as const;

  return Math.hypot(Math.max(outside[0], 0), Math.max(outside[1], 0)) + Math.min(Math.max(...outside), 0) - radius;
}

function inset(at: Strip, by: number): Strip {
  return { start: at.start + by, finish: at.finish - by, left: at.left + by, right: at.right - by };
}

/** A white fill with a red border, over black. */
function bordered(along: number, across: number, at: Strip, width: number, radius: number): Rgb {
  const outer = coverage(distance(along, across, at, radius));
  const inner = coverage(distance(along, across, inset(at, width), Math.max(radius - width, 0)));

  return [255 * outer, 255 * inner, 255 * inner];
}

/** The error function by its series; exact to more digits than a level needs for the arguments here. */
function erf(x: number): number {
  if (Math.abs(x) > 5) return Math.sign(x);
  let term = x;
  let sum = x;

  for (let n = 1; n < 120; n += 1) {
    term *= (-x * x) / n;
    sum += term / (2 * n + 1);
  }

  return (2 / Math.sqrt(Math.PI)) * sum;
}

function gray(share: number): Rgb {
  return [255 * share, 255 * share, 255 * share];
}

const BORDER = 5;
const RADIUS = 10;

/** Small enough that one strip's shadow does not reach the next. */
const BLUR = 2;

/** The length in points of the gradient's ramp, which sits at the end that is on the screen. */
const RAMP = 40;

const SIDE_CASE: Case = {
  name: "sides",
  tolerance: 0,
  nodes: (place) => [strip(place, { fill: "#ffffff" })],
  color: (along, across, at) => gray(coverage(distance(along, across, at, 0))),
};

const CASES: readonly Case[] = [
  SIDE_CASE,
  {
    name: "flip",
    tolerance: 0,
    nodes: (place) => [strip(place, { fill: "#ffffff", scaleX: -1, scaleY: -1 })],
    color: SIDE_CASE.color,
  },
  {
    name: "border",
    tolerance: 1,
    nodes: (place) => [strip(place, { fill: "#ffffff", borderWidth: BORDER, borderColor: "#ff0000" })],
    color: (along, across, at, scale) => bordered(along, across, at, BORDER * scale, 0),
  },
  {
    name: "corner",
    tolerance: 1,
    nodes: (place) => [strip(place, { fill: "#ffffff", radius: RADIUS, borderWidth: BORDER, borderColor: "#ff0000" })],
    color: (along, across, at, scale) => bordered(along, across, at, BORDER * scale, RADIUS * scale),
  },
  {
    name: "shadow",
    tolerance: 1,
    nodes: (place) => [strip(place, { shadowColor: "#ffffff", shadowBlur: BLUR })],
    color: (along, across, at, scale) => gray(0.5 - 0.5 * erf(distance(along, across, at, 0) / (BLUR * scale * 0.5 * Math.SQRT2))),
  },
  {
    name: "clip",
    tolerance: 1,
    // The child covers the screen and more, so every edge in the picture is the clip's.
    nodes: (place) => [strip(place, { clip: true, radius: RADIUS }), { parent: -2, kind: "View", style: box({ axis: place.axis, start: -place.start - 50, length: 500, side: -50, breadth: 200 }, { fill: "#ffffff" }) }],
    color: (along, across, at, scale) => gray(coverage(distance(along, across, at, RADIUS * scale))),
  },
];

/** Where the end is, in points. A near end is the start itself, near 0, where a float holds any fraction: this one is not a multiple of
 * the 1/64 that a float near 150,000 holds, and the values at it (214.2 and 193.8) are far from one that rounds either way. A far end is start plus length, two floats near 200,000 or 300,000, so its fraction is one
 * they hold: 3/32, and 1/64 in points at scale 1.5, which is 3/128 in pixels and more than a float near 300,000 holds. */
function endPosition(end: End, scale: number): number {
  if (end === "near") return Math.fround(64.16);

  return scale === 1 ? 64 + 3 / 32 : 64 + 1 / 64;
}

function assertHeld(...values: readonly number[]): void {
  for (const value of values) if (Math.fround(value) !== value) throw new Error(`${value} is not a 32-bit float`);
}

function placeOf(axis: Axis, end: End, scale: number, index: number): Place {
  const length = (LENGTHS[index] ?? 0) / scale;
  // The app's own numbers are 32-bit floats. These are exact in one, so what is lost after them is the engine's.
  const held = Math.round(length * 32) / 32;
  const start = end === "near" ? endPosition(end, scale) : endPosition(end, scale) - held;

  assertHeld(start, held);

  return { axis, start, length: held, side: MARGIN + index * PITCH };
}

function stripOf(place: Place, scale: number): Strip {
  return { start: place.start * scale, finish: (place.start + place.length) * scale, left: place.side * scale, right: (place.side + STRIP) * scale };
}

/** The nodes of one picture: a black root, then each strip. A parent of -2 is the node before it. */
function picture(nodes: readonly NodeSpec[]): AppSpec {
  const root: NodeSpec = { parent: -1, kind: "View", style: entries({ widthPercent: 100, heightPercent: 100, fill: "#000000" }) };

  return { nodes: [root, ...nodes.map((node, index) => (node.parent === -2 ? { ...node, parent: index } : node))] };
}

async function drawNodes(scenario: Scenario, name: string, nodes: readonly NodeSpec[], scale: number): Promise<Image> {
  const host = await openNative(DEFAULT_BACKEND, await genAppBundle(), picture(nodes), { size: VIEWPORT, scale, env: { ...scenario.environment, SCX_DAMAGE_CHECK: "1" } });

  try {
    const raw = join(host.directory, "picture.rgba");
    const { size } = await host.snap({ cold: true, raw });
    const { errors } = await host.state();

    expect(errors, JSON.stringify(host.takeConsole().slice(0, 3))).toBe(0);
    const image = { width: size[0], height: size[1], rgba: new Uint8Array(readFileSync(raw)) };

    writeFileSync(join(ARTIFACT_DIR, `${scenario.slug}-${name}-x${scale}.png`), encodePng(image));

    return image;
  } finally {
    await host.close();
  }
}

function pixelOn(image: Image, axis: Axis, along: number, across: number): Pixel {
  return axis === "y" ? pixelAt(image, across, along) : pixelAt(image, along, across);
}

function worst(actual: Pixel, expected: readonly number[]): number {
  return Math.max(...expected.map((value, channel) => Math.abs((actual[channel] ?? 0) - Math.round(value))));
}

type Problem = { readonly length: number; readonly along: number; readonly across: number; readonly actual: string; readonly expected: string; readonly against: string };

/** The pixels around the end of one strip that are not what arithmetic says, or not what the shortest strip has. */
function problemsOf(image: Image, side: { readonly axis: Axis; readonly end: End }, scale: number, index: number, place: Place, one: Case): Problem[] {
  const { axis } = side;
  const at = stripOf(place, scale);
  const end = Math.floor(endPosition(side.end, scale) * scale);
  const shift = Math.round(index * PITCH * scale);
  const problems: Problem[] = [];

  for (let along = end - REACH; along <= end + REACH; along += 1) {
    for (let across = Math.floor(at.left) - BESIDE; across < Math.ceil(at.right) + BESIDE; across += 1) {
      const actual = pixelOn(image, axis, along, across);
      const expected = one.color(along + 0.5, across + 0.5, at, scale);
      const small = pixelOn(image, axis, along, across - shift);
      const where = { length: LENGTHS[index] ?? 0, along, across, actual: actual.join() };

      if (worst(actual, expected) > one.tolerance) problems.push({ ...where, expected: expected.map((value) => value.toFixed(2)).join(), against: "arithmetic" });

      if (worst(actual, small) > one.tolerance) problems.push({ ...where, expected: small.join(), against: "the short box" });
    }
  }

  return problems;
}

function record(image: Image, scenario: Scenario, side: (typeof SIDES)[number], scale: number, one: Case, place = placeOf(side.axis, side.end, scale, 0)): void {
  const end = Math.floor(endPosition(side.end, scale) * scale);
  const middle = (index: number): number => Math.round((MARGIN + index * PITCH + STRIP / 2) * scale);
  const first = stripOf(place, scale);

  measured[`${one.name} ${side.name} x${scale} ${scenario.slug}`] = {
    expected: Number(one.color(end + 0.5, middle(0) + 0.5, first, scale)[0].toFixed(2)),
    byLength: Object.fromEntries(LENGTHS.map((length, index) => [String(length), pixelOn(image, side.axis, end, middle(index))[0]])),
  };
}

afterAll(() => {
  writeFileSync(join(ARTIFACT_DIR, "measured.json"), JSON.stringify(measured, null, 2) + "\n");
});

for (const scenario of SCENARIOS) {
  for (const scale of SCALES) {
    describe(`${scenario.slug} x${scale}`, () => {
      for (const one of CASES) {
        for (const side of SIDES) {
          test(`[${one.name}] ${side.name}`, async () => {
            const places = LENGTHS.map((_length, index) => placeOf(side.axis, side.end, scale, index));
            const image = await drawNodes(scenario, `${one.name}-${side.name}`, places.flatMap((place) => one.nodes(place)), scale);

            record(image, scenario, side, scale, one);
            const problems = places.flatMap((place, index) => problemsOf(image, side, scale, index, place, one));

            expect(problems.slice(0, 6), `${problems.length} pixels`).toEqual([]);
          }, TIMEOUT_MS);
        }
      }

      test("[clip] text under a rounded clip", async () => {
        const texts = (place: Place): readonly NodeSpec[] => [
          strip(place, { clip: true, radius: RADIUS }),
          { parent: -2, kind: "Text", text: "HHH", style: entries({ positionType: "absolute", left: 0, top: -place.start + endPosition("far", scale) - 12, fontSize: 24, textColor: "#ffffff" }) },
        ];

        const places = LENGTHS.map((_length, index) => placeOf("y", "far", scale, index));
        const image = await drawNodes(scenario, "clip-text", places.flatMap(texts), scale);
        const row = Math.floor(endPosition("far", scale) * scale) - 2;
        const lit = Array.from({ length: Math.round(STRIP * scale) }, (_, column) => pixelOn(image, "y", row, Math.round(MARGIN * scale) + column)[0]);

        expect(Math.max(...lit), "the short strip has text").toBeGreaterThan(200);
        const against: Case = { name: "clip", tolerance: 1, nodes: texts, color: () => [0, 0, 0] };
        const problems = places.flatMap((place, index) => problemsOf(image, { axis: "y", end: "far" }, scale, index, place, against)).filter((problem) => problem.against === "the short box");

        expect(problems.slice(0, 6), `${problems.length} pixels`).toEqual([]);
      }, TIMEOUT_MS);

      test("[level] the top of a half-filled box", async () => {
        const start = endPosition("far", scale);

        const places = LENGTHS.map((_length, index) => ({ ...placeOf("y", "far", scale, index), start }));

        const nodes = places.map((place) => {
          assertHeld(start - place.length, place.length * 2);

          return strip({ ...place, start: start - place.length, length: place.length * 2 }, { fill: "#ffffff", fillLevel: 0.5 });
        });

        const image = await drawNodes(scenario, "level", nodes, scale);
        const top = { name: "top", axis: "y", end: "far" } as const;

        record(image, scenario, top, scale, { ...SIDE_CASE, name: "level" }, places[0]);
        const problems = places.flatMap((place, index) => problemsOf(image, top, scale, index, place, SIDE_CASE));

        expect(problems.slice(0, 6), `${problems.length} pixels`).toEqual([]);
      }, TIMEOUT_MS);

      for (const side of SIDES) {
        test(`[gradient] ${side.name}`, async () => {
          const angle = side.axis === "y" ? 180 : 90;

          const ramp = (place: Place): { from: number; to: number } => (side.end === "near" ? { from: 0, to: RAMP / place.length } : { from: 1 - RAMP / place.length, to: 1 });

          const gradient: Case = {
            name: "gradient",
            // The stops are 32-bit floats: 1/300,000 of the line is a pixel, and a float near 1 holds it to 0.02 pixels.
            tolerance: 1,
            nodes: (place) => [strip(place, { fill: "#000000", gradientTo: "#ffffff", gradientAngle: angle, gradientFromStop: ramp(place).from, gradientToStop: ramp(place).to })],
            color: (along, across, at) => {
              const start = side.end === "near" ? at.start : at.finish - RAMP * scale;

              return gray(Math.min(Math.max((along - start) / (RAMP * scale), 0), 1) * coverage(distance(along, across, at, 0)));
            },
          };

          const places = LENGTHS.map((_length, index) => placeOf(side.axis, side.end, scale, index));
          const image = await drawNodes(scenario, `gradient-${side.name}`, places.flatMap((place) => gradient.nodes(place)), scale);

          record(image, scenario, side, scale, gradient);
          const problems = places.flatMap((place, index) => problemsOf(image, side, scale, index, place, gradient));

          expect(problems.slice(0, 6), `${problems.length} pixels`).toEqual([]);
        }, TIMEOUT_MS);
      }
    });
  }
}
