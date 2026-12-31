/**
 * Makes the fixed scene files of row R18 and records their hashes: `bun tools/ref/fixed-scenes.ts`, on the Windows PC only, after a
 * build. Every scene of paint-lab, hello and cards at 1.5 (fractional edges), and the first apps of the corpus at the three scales,
 * 50 in all. The files are an input: draw them again only when the scene file's format or the set changes.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { APPS, assertAsked, corpusSpecs, drawEach, scenesOf, shoot, target } from "./apps.ts";
import { FIXED_HASHES, FIXED_SCENES, hashLine, packFixed, renderBoth, renderFixed, sha256 } from "./fixed.ts";

import type { Target } from "./apps.ts";
import type { Fixed } from "./fixed.ts";

const COUNT = 50;
const NAMED_SCALE = 1.5;
const JOBS = 4;

type Drawn = { readonly name: string; readonly scene: Uint8Array };

async function named(asked: Target): Promise<Drawn[]> {
  const drawn: Drawn[] = [];

  for (const [set, executable] of APPS) {
    for (const entry of await scenesOf(executable, asked)) {
      const shot = await shoot(entry, NAMED_SCALE, asked);

      assertAsked(asked, shot.adapter);
      drawn.push({ name: `${set}/${entry.name}/x${NAMED_SCALE}`, scene: shot.scene });
    }
  }

  return drawn;
}

async function corpus(asked: Target, count: number): Promise<Drawn[]> {
  const drawn: Drawn[] = Array.from({ length: count });

  await drawEach(corpusSpecs(count), asked, { jobs: JOBS, withScene: true }, (at, app) => {
    if (app.scene === undefined) throw new Error(`app ${at} has no scene file`);
    drawn[at] = { name: `app-${at}/x${app.scale}`, scene: app.scene };
  });

  return drawn;
}

const asked = target(undefined, false);
const scenes = await named(asked);

scenes.push(...(await corpus(asked, COUNT - scenes.length)));

const fixed: Fixed[] = scenes.map(({ name, scene }) => ({ name, scene, picture: renderFixed({ name, scene, picture: new Uint8Array() }, "exact").rgba }));
const file = packFixed(fixed);

mkdirSync(dirname(FIXED_SCENES), { recursive: true });

writeFileSync(FIXED_SCENES, file);

writeFileSync(FIXED_HASHES, fixed.map((entry) => `${hashLine(entry.scene, renderBoth(entry), entry.name)}\n`).join(""));

console.log(`wrote ${fixed.length} scenes: ${FIXED_SCENES}, ${file.length} bytes, SHA-256 ${sha256(new Uint8Array(file))}`);
