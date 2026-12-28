import { createHash } from "node:crypto";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";

import type { Picture } from "./compare.ts";

/**
 * The pictures of the generated corpus in one file, so that another machine can compare its own with them: the magic, the length
 * of a JSON header, the header, each app's RGBA bytes compressed with brotli, and the SHA-256 of everything before it. A reader
 * refuses a file that is empty, cut, altered or of another length than it says.
 */

const MAGIC = Buffer.from("SCXCORP1");
const DIGEST_BYTES = 32;

export type CorpusApp = { /** SHA-256 of the resolved spec: another generator gives another app. */ readonly spec: string; readonly scale: number; readonly picture: Picture };

export type CorpusHeader = {
  readonly seed: number;
  /** SHA-256 over the sources that decide a picture (engine, packages, assets, the generator). */
  readonly sources: string;
  readonly commit: string;
  readonly adapter: string;
  readonly date: string;
};

export type Corpus = CorpusHeader & { readonly apps: readonly CorpusApp[] };

type Entry = { readonly spec: string; readonly scale: number; readonly width: number; readonly height: number; readonly bytes: number };

export function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function encodeCorpus(corpus: Corpus): Buffer {
  const blobs = corpus.apps.map((app) => brotliCompressSync(app.picture.rgba, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }));
  const apps: Entry[] = corpus.apps.map((app, at) => ({ spec: app.spec, scale: app.scale, width: app.picture.width, height: app.picture.height, bytes: blobs[at]?.length ?? 0 }));
  const { seed, sources, commit, adapter, date } = corpus;
  const header = Buffer.from(JSON.stringify({ seed, sources, commit, adapter, date, apps }));
  const length = Buffer.alloc(4);

  length.writeUInt32LE(header.length);
  const body = Buffer.concat([MAGIC, length, header, ...blobs]);

  return Buffer.concat([body, createHash("sha256").update(body).digest()]);
}

export function decodeCorpus(file: Buffer): Corpus {
  const body = file.subarray(0, Math.max(0, file.length - DIGEST_BYTES));

  if (body.length < MAGIC.length + 4 || !body.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("not a corpus file, or cut short");

  if (!createHash("sha256").update(body).digest().equals(file.subarray(body.length))) throw new Error("the corpus file is cut or altered: its SHA-256 does not match");
  const start = MAGIC.length + 4 + body.readUInt32LE(MAGIC.length);
  // SAFETY: the header encodeCorpus wrote; the digest above proves these are its bytes.
  const header = JSON.parse(body.subarray(MAGIC.length + 4, start).toString("utf8")) as CorpusHeader & { readonly apps: readonly Entry[] };

  if (header.apps.length === 0) throw new Error("the corpus file has no apps");
  let at = start;

  const apps = header.apps.map((entry, index) => {
    const rgba = new Uint8Array(brotliDecompressSync(body.subarray(at, at + entry.bytes)));

    at += entry.bytes;

    if (rgba.length !== entry.width * entry.height * 4) throw new Error(`app ${index} of the corpus has ${rgba.length} bytes, not ${entry.width}x${entry.height}x4`);

    return { spec: entry.spec, scale: entry.scale, picture: { width: entry.width, height: entry.height, rgba } };
  });

  if (at !== body.length) throw new Error("the corpus file has bytes after its last picture");

  return { seed: header.seed, sources: header.sources, commit: header.commit, adapter: header.adapter, date: header.date, apps };
}

/** Refuses two sets of apps that are not the same apps drawn from the same sources. */
export function assertSameCorpus(theirs: Corpus, ours: { readonly sources: string; readonly specs: readonly string[] }): void {
  if (theirs.sources !== ours.sources) throw new Error(`the file was drawn from other sources (commit ${theirs.commit}); check out its drawing sources, build, and run again`);

  if (theirs.apps.length !== ours.specs.length) throw new Error(`the file has ${theirs.apps.length} apps and this run has ${ours.specs.length}`);
  const at = theirs.apps.findIndex((app, index) => app.spec !== ours.specs[index]);

  if (at >= 0) throw new Error(`app ${at} of the file is another app than the one this generator makes`);
}
