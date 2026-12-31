/** Rows R66 to R68 of README.md: the fixed scenes, what they hold, and whether this machine's reference gives the recorded output. */
import { describe, expect, test } from "bun:test";

import { difference, hashLine, parseHashes, readFixed, readHashes, renderBoth, sha256, unpackFixed, packFixed } from "./fixed.ts";
import { readScene } from "./scene.ts";

import type { BoxInstance, GlyphInstance, RefScene } from "./scene.ts";

const TIMEOUT_MS = 120_000;
const list = readFixed();

/** The bits of schema/instance.json's flags. */
function boxKinds({ flags, border_width: border }: BoxInstance): string[] {
  const has = [["shadow", (flags & 1) !== 0], ["gradient", (flags & 2) !== 0], ["clipped box", (flags & 4) !== 0], ["border", (flags & 1) === 0 && border > 0]] as const;
  const kinds = has.flatMap(([kind, on]) => (on ? [kind] : []));

  return kinds.length === 0 ? ["plain"] : kinds;
}

function glyphKinds({ flags, uv }: GlyphInstance): string[] {
  const kinds = ["glyph"];

  if ((flags & 4) !== 0) kinds.push("clipped glyph");

  if (uv[2] < 0 || uv[3] < 0) kinds.push("mirrored glyph");

  return kinds;
}

const kindsOf = ({ rects, glyphs }: RefScene) => [...rects.flatMap(boxKinds), ...glyphs.flatMap(glyphKinds)];

describe("the fixed scenes of row R18", () => {
  test("[fixed-cover] 50 scenes with a recorded line each, every instance kind and the three scales", () => {
    const scenes = list.map(({ scene }) => readScene(scene));

    expect(list.length).toBe(50);
    expect(new Set(list.map(({ name }) => name)).size).toBe(50);
    expect([...readHashes().keys()]).toEqual(list.map(({ name }) => name));
    expect([...new Set(scenes.flatMap(kindsOf))].toSorted()).toEqual(["border", "clipped box", "clipped glyph", "glyph", "gradient", "mirrored glyph", "plain", "shadow"]);
    expect([...new Set(scenes.map(({ scale }) => scale))].toSorted()).toEqual([1, 1.5, 2]);
  });

  test("[fixed-inputs] [differs-said] [both-ways] every scene file is the recorded one and the reference gives the recorded output of both ways", () => {
    const recorded = readHashes();
    const differences = list.flatMap((fixed) => difference(fixed, recorded.get(fixed.name), renderBoth(fixed)) ?? []);

    expect(differences).toEqual([]);
  }, TIMEOUT_MS);

  test("[differs-said] a difference says the scene, the pixels and the levels, or that only the masks differ", () => {
    const [first] = list;

    if (first === undefined) throw new Error("no fixed scene");
    const frames = renderBoth(first);
    const recorded = parseHashes(hashLine(first.scene, frames, first.name)).get(first.name);
    const rgba = frames.exact.rgba.slice();
    const safe = frames.exact.safe.slice();
    const roundedSafe = frames.rounded.safe.slice();

    rgba[4] = (rgba[4] ?? 0) ^ 2;
    safe[0] = (safe[0] ?? 0) ^ 1;
    roundedSafe[0] = (roundedSafe[0] ?? 0) ^ 1;
    expect(difference(first, recorded, frames)).toBeUndefined();
    expect(difference(first, recorded, { ...frames, exact: { ...frames.exact, rgba } })).toBe(`${first.name}: 1 pixels of the picture differ from the recorded one, by at most 2 levels`);
    expect(difference(first, recorded, { ...frames, exact: { ...frames.exact, safe } })).toContain("the picture is the recorded one");
    expect(difference(first, recorded, { ...frames, rounded: { ...frames.rounded, safe: roundedSafe } })).toContain("the rounded output is not the recorded one");
    expect(difference({ ...first, scene: first.scene.slice(1) }, recorded, frames)).toContain("the scene file is not the recorded one");
  });

  test("[fixed-inputs] the packed file comes back byte for byte", () => {
    const some = list.slice(0, 2);
    const back = unpackFixed(packFixed(some));

    expect(back.map(({ name, scene, picture }) => [name, sha256(scene), sha256(picture)])).toEqual(some.map(({ name, scene, picture }) => [name, sha256(scene), sha256(picture)]));
  }, TIMEOUT_MS);
});
