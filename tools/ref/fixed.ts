/**
 * The fixed scene files that show whether the reference computes the same pictures on every machine (row R18 of the design). One
 * packed file holds each scene file and the reference's exact picture of it on the PC; `fixed/hashes.txt` holds, per scene, the
 * SHA-256 of the scene file and of the reference's output there with each way of blending, exact then rounded.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";

import { render } from "./render.ts";
import { readScene } from "./scene.ts";

import type { Blend, RefFrame } from "./render.ts";

export const FIXED_SCENES = join(import.meta.dir, "fixed", "scenes.br");
export const FIXED_HASHES = join(import.meta.dir, "fixed", "hashes.txt");

export type Fixed = { readonly name: string; readonly scene: Uint8Array; /** The reference's picture on the PC, for the size of a difference. */ readonly picture: Uint8Array };

type Entry = { readonly name: string; readonly scene: number; readonly picture: number };

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Everything the reference says about a scene: the picture, the safe pixels, who drew each, and what it refused. */
export function outputHash({ rgba, safe, drawsPerPixel, owner, findings }: RefFrame): string {
  const hash = createHash("sha256");

  for (const part of [rgba, safe, drawsPerPixel, new Uint8Array(owner.buffer, owner.byteOffset, owner.byteLength)]) hash.update(part);

  return hash.update(JSON.stringify(findings)).digest("hex");
}

/** A u32 length, the names and sizes as JSON, then every scene file and picture, compressed as one so that equal atlases cost once. */
export function packFixed(list: readonly Fixed[]): Buffer {
  const header = Buffer.from(JSON.stringify(list.map(({ name, scene, picture }) => ({ name, scene: scene.length, picture: picture.length }))));
  const length = Buffer.alloc(4);

  length.writeUInt32LE(header.length);
  const plain = Buffer.concat([length, header, ...list.flatMap(({ scene, picture }) => [scene, picture])]);

  return brotliCompressSync(plain, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: constants.BROTLI_MAX_WINDOW_BITS, [constants.BROTLI_PARAM_SIZE_HINT]: plain.length } });
}

export function unpackFixed(file: Uint8Array): Fixed[] {
  const plain = brotliDecompressSync(file);
  let at = 4 + plain.readUInt32LE(0);
  // SAFETY: the header packFixed wrote; a changed file fails to decompress or fails the recorded hashes.
  const entries = JSON.parse(plain.subarray(4, at).toString("utf8")) as readonly Entry[];
  const take = (bytes: number) => new Uint8Array(plain.subarray(at, (at += bytes)));
  const list = entries.map(({ name, scene, picture }) => ({ name, scene: take(scene), picture: take(picture) }));

  if (at !== plain.length) throw new Error(`the fixed scenes end at byte ${at} of ${plain.length}`);

  return list;
}

export const readFixed = () => unpackFixed(new Uint8Array(readFileSync(FIXED_SCENES)));

export type Recorded = { readonly scene: string } & Readonly<Record<Blend, string>>;

/** The reference's output for one scene with each way of blending. */
export type Frames = Readonly<Record<Blend, RefFrame>>;

export function parseHashes(text: string): ReadonlyMap<string, Recorded> {
  const lines = text.replaceAll("\r", "").split("\n").filter((line) => line !== "");

  return new Map(lines.map((line) => {
    const [scene = "", exact = "", rounded = "", name = ""] = line.split(" ");

    return [name, { scene, exact, rounded }];
  }));
}

export const readHashes = () => parseHashes(readFileSync(FIXED_HASHES, "utf8"));

export const hashLine = (scene: Uint8Array, { exact, rounded }: Frames, name: string) => `${sha256(scene)} ${outputHash(exact)} ${outputHash(rounded)} ${name}`;

/** How far two pictures of the same size are apart. */
function apart(expected: Uint8Array, actual: Uint8Array) {
  let pixels = 0;
  let worst = 0;

  for (let at = 0; at < expected.length; at += 4) {
    let delta = 0;

    for (let channel = 0; channel < 4; channel += 1) delta = Math.max(delta, Math.abs((expected[at + channel] ?? 0) - (actual[at + channel] ?? 0)));

    if (delta === 0) continue;
    pixels += 1;
    worst = Math.max(worst, delta);
  }

  return { pixels, worst };
}

/** How the exact output is not the recorded one. The packed picture is this way's, so the size is known. */
function exactDifference(picture: Uint8Array, hash: string, frame: RefFrame): string | undefined {
  if (outputHash(frame) === hash) return undefined;

  if (frame.rgba.length !== picture.length) return `the picture has ${frame.rgba.length} bytes, the recorded one ${picture.length}`;
  const { pixels, worst } = apart(picture, frame.rgba);

  if (pixels === 0) return "the picture is the recorded one; the safe pixels, draws, owners or findings differ";

  return `${pixels} pixels of the picture differ from the recorded one, by at most ${worst} levels`;
}

function roundedDifference(hash: string, frame: RefFrame): string | undefined {
  return outputHash(frame) === hash ? undefined : "the rounded output is not the recorded one (no rounded picture is stored, so by how much is not known)";
}

/** Why one scene's output here is not the recorded one; nothing when it is. */
export function difference({ name, scene, picture }: Fixed, recorded: Recorded | undefined, { exact, rounded }: Frames): string | undefined {
  if (recorded === undefined) return `${name}: no recorded hashes`;

  if (sha256(scene) !== recorded.scene) return `${name}: the scene file is not the recorded one`;
  const wrong = [exactDifference(picture, recorded.exact, exact), roundedDifference(recorded.rounded, rounded)].filter((part) => part !== undefined);

  return wrong.length === 0 ? undefined : `${name}: ${wrong.join("; ")}`;
}

export const renderFixed = ({ scene }: Fixed, blend: Blend) => render(readScene(scene), blend);

export const renderBoth = (fixed: Fixed): Frames => ({ exact: renderFixed(fixed, "exact"), rounded: renderFixed(fixed, "rounded") });
