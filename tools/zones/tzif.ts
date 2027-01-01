/**
 * Reads the pinned tzdata package: the zip, the compiled TZif files (RFC 9636) and the TZ string that ends each one. The
 * later changes of a zone are only in that string, so they are worked out here, by walking the calendar and apart from
 * core/answers/zones.ts, which the generator checks against this.
 */
import { inflateRawSync } from "node:zlib";

/** The files of a zip by name, from its central directory. */
export function unzip(zip: Buffer): Map<string, () => Buffer> {
  const end = zip.lastIndexOf(Buffer.from("504b0506", "hex"));
  let at = zip.readUInt32LE(end + 16);
  const files = new Map<string, () => Buffer>();

  for (let index = 0; index < zip.readUInt16LE(end + 10); index += 1) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);

    files.set(name, () => {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);

      return method === 0 ? data : inflateRawSync(data);
    });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }

  return files;
}

export type Transition = { readonly at: number; readonly offset: number };

export type Source = { readonly transitions: readonly Transition[]; readonly footer: string };

type Counts = { readonly isUt: number; readonly isStd: number; readonly leap: number; readonly time: number; readonly type: number; readonly chars: number };

function countsAt(file: Buffer, at: number): Counts {
  const read = (index: number): number => file.readUInt32BE(at + 20 + index * 4);

  return { isUt: read(0), isStd: read(1), leap: read(2), time: read(3), type: read(4), chars: read(5) };
}

const bodyLength = (counts: Counts, width: number): number =>
  counts.time * (width + 1) + counts.type * 6 + counts.chars + counts.leap * (width + 4) + counts.isStd + counts.isUt;

export function readTzif(file: Buffer): Source {
  const first = 44 + bodyLength(countsAt(file, 0), 4);
  const counts = countsAt(file, first);
  const times = first + 44;
  const indexes = times + counts.time * 8;
  const types = indexes + counts.time;

  const transitions = Array.from({ length: counts.time }, (_, index) => ({
    at: Number(file.readBigInt64BE(times + index * 8)),
    offset: file.readInt32BE(types + file.readUInt8(indexes + index) * 6),
  }));

  const footer = file.toString("utf8", first + 44 + bodyLength(counts, 8)).trim();

  return { transitions, footer };
}

const CLOCK = /^([+-]?)(\d+)(?::(\d+))?$/u;

function clock(text: string): number {
  const [, sign, hours = "0", minutes = "0"] = CLOCK.exec(text) ?? [];

  return (sign === "-" ? -1 : 1) * (Number(hours) * 3600 + Number(minutes) * 60);
}

/** The day "Mm.w.d" of a year, as seconds of its midnight read as UTC. Week 5 is the last one in the month. */
function dayOf(year: number, text: string): number {
  const [month = 0, week = 0, weekday = 0] = text.slice(1).split(".").map(Number);
  const matching: number[] = [];

  for (let date = new Date(Date.UTC(year, month - 1, 1)); date.getUTCMonth() === month - 1; date = new Date(date.getTime() + 86_400_000)) {
    if (date.getUTCDay() === weekday) matching.push(date.getTime() / 1000);
  }

  return matching[Math.min(week, matching.length) - 1] ?? Number.NaN;
}

const FOOTER = /^(?:<[^>]+>|[A-Za-z]+)([+-]?[\d:]+)(?:(?:<[^>]+>|[A-Za-z]+)([+-]?[\d:]+)?,(M[\d.]+)(?:\/([+-]?[\d:]+))?,(M[\d.]+)(?:\/([+-]?[\d:]+))?)?$/u;

export type FooterChanges = { readonly standard: number; readonly changes: readonly Transition[] };

export type ZoneChanges = { readonly initial: number; readonly changes: readonly Transition[] };

/** The changes a TZ string gives in the years `from` to `to`, and the offset when it has none. */
export function footerChanges(footer: string, from: number, to: number): FooterChanges {
  const parts = FOOTER.exec(footer);

  if (parts === null) throw new Error(`unknown form of TZ string: ${footer}`);
  const [, standardText = "0", summerText, start, startTime = "2", end, endTime = "2"] = parts;
  const standard = -clock(standardText);

  if (start === undefined || end === undefined) return { standard, changes: [] };
  const summer = summerText === undefined ? standard + 3600 : -clock(summerText);
  const changes: Transition[] = [];

  for (let year = from; year <= to; year += 1) {
    changes.push({ at: dayOf(year, start) + clock(startTime) - standard, offset: summer });
    changes.push({ at: dayOf(year, end) + clock(endTime) - summer, offset: standard });
  }

  return { standard, changes: changes.toSorted((a, b) => a.at - b.at) };
}

/** A zone as the source states it: every change from the first year to the last, explicit ones first, then the TZ string's. */
export function sourceChanges(source: Source, from: number, to: number): ZoneChanges {
  const start = Date.UTC(from, 0, 1) / 1000;
  const stop = Date.UTC(to + 1, 0, 1) / 1000;
  const last = source.transitions.at(-1)?.at ?? Number.NEGATIVE_INFINITY;
  const rule = footerChanges(source.footer, from - 1, to + 1);
  const all = [...source.transitions, ...rule.changes.filter((change) => change.at > last)];
  const before = all.findLast((change) => change.at <= start);
  let offset = before?.offset ?? rule.standard;
  const initial = offset;
  const changes: Transition[] = [];

  for (const change of all) {
    if (change.at <= start || change.at >= stop || change.offset === offset) continue;
    offset = change.offset;
    changes.push(change);
  }

  return { initial, changes };
}
