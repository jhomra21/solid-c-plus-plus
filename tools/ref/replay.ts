/**
 * Judges a failure the tear rule `picture-equals-reference` kept: `bun tools/ref/replay.ts <scene.bin> <gpu.rgba>`. The way of
 * blending and the caps are read from finding.json beside the scene, so it needs neither the app nor a GPU. Exit 0: the picture
 * passes; 1: it fails, with the rule's line; 2: the files cannot be read.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { judge, problemOf } from "./judge.ts";
import { readScene } from "./scene.ts";

import type { ClassCaps } from "./caps.ts";
import type { Blend } from "./render.ts";

type Kept = { readonly blend: Blend; readonly caps: ClassCaps };

function main(): number {
  const [sceneFile, rawFile] = Bun.argv.slice(2);

  if (sceneFile === undefined || rawFile === undefined) {
    console.error("usage: bun tools/ref/replay.ts <scene.bin> <gpu.rgba>");

    return 2;
  }

  const scene = readScene(new Uint8Array(readFileSync(sceneFile)));
  // SAFETY: finding.json is what the rule wrote beside the scene.
  const { blend, caps } = JSON.parse(readFileSync(join(dirname(sceneFile), "finding.json"), "utf8")) as Kept;
  const judged = judge(scene, { width: scene.width, height: scene.height, rgba: new Uint8Array(readFileSync(rawFile)) }, blend, caps);

  if (!judged.failed) {
    console.log(`picture-equals-reference: the picture passes (${blend}, ${judged.milliseconds} ms)`);

    return 0;
  }

  const { line, owner } = problemOf(judged, caps);

  console.log(`picture-equals-reference: ${line}\nowner: ${owner}`);

  return 1;
}

process.exit(main());
