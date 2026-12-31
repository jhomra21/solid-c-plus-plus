/**
 * Renders the fixed scene files and prints one SHA-256 of the reference's output per scene, so that two machines can be compared
 * (row R18): `bun tools/ref/hashes.ts`. A difference from the recorded hashes is listed with its size and exits 1. No GPU is used.
 */
import { difference, outputHash, readFixed, readHashes, renderFixed } from "./fixed.ts";

const recorded = readHashes();
const differences: string[] = [];

for (const fixed of readFixed()) {
  const frame = renderFixed(fixed);
  const wrong = difference(fixed, recorded.get(fixed.name), frame);

  console.log(`${outputHash(frame)} ${fixed.name}`);

  if (wrong !== undefined) differences.push(wrong);
}

for (const line of differences) console.log(`DIFFERS ${line}`);

console.log(`${process.platform} ${process.arch}: ${differences.length} scenes differ from the recorded hashes`);

if (differences.length > 0) process.exitCode = 1;
