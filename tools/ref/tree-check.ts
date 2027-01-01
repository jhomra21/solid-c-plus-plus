/**
 * Compares a scene file with the tree dump of the same frame. The tear rule `instances-match-tree` runs it on each case, and a
 * failure it kept replays with `bun tools/ref/tree-check.ts <tree.json> <scene.bin>`, with no app and no GPU. Exit 0: the instances
 * match; 1: they do not, with the rule's line; 2: the files cannot be read.
 */
import { readFileSync } from "node:fs";

import { readScene } from "./scene.ts";
import { readDump } from "./tree-dump.ts";
import { matchScene } from "./tree-match.ts";
import { expectedItems } from "./tree-model.ts";

import type { RefScene } from "./scene.ts";
import type { Matched } from "./tree-match.ts";

export function againstTree(tree: string, scene: RefScene): Matched {
  return matchScene(scene, expectedItems(readDump(tree), { scale: scene.scale, width: scene.width, height: scene.height }));
}

function read(treeFile: string, sceneFile: string): Matched | undefined {
  try {
    return againstTree(readFileSync(treeFile, "utf8"), readScene(new Uint8Array(readFileSync(sceneFile))));
  } catch (thrown) {
    console.error(String(thrown));

    return undefined;
  }
}

function main(): number {
  const [treeFile, sceneFile] = Bun.argv.slice(2);

  if (treeFile === undefined || sceneFile === undefined) {
    console.error("usage: bun tools/ref/tree-check.ts <tree.json> <scene.bin>");

    return 2;
  }

  const matched = read(treeFile, sceneFile);

  if (matched === undefined) return 2;

  if (matched.problem === undefined) {
    console.log(`instances-match-tree: ${matched.boxes} boxes, ${matched.shadows} shadows and ${matched.glyphs} glyphs match the tree`);

    return 0;
  }

  console.log(`instances-match-tree: ${matched.problem}`);

  return 1;
}

if (import.meta.main) process.exit(main());
