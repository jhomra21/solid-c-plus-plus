/**
 * Time zone questions, over the generated table (tools/zones/gen-zones.ts). The table holds for each zone a rule in the form
 * of a POSIX TZ string and, where that rule does not give all changes, a list of them before it takes over. Offsets are
 * seconds east of UTC (the TZ string writes them west). Instants are seconds.
 */
import { fold } from "../fold.ts";
import { FROM, NAMES, ZONES } from "./zone-data.ts";
import type { Written } from "./number.ts";

const DAY = 86_400;

type Change = { readonly at: number; readonly offset: number };

type Day = { readonly month: number; readonly week: number; readonly weekday: number; readonly time: number };

type Rule = { readonly standard: number; readonly summer: { readonly offset: number; readonly start: Day; readonly end: Day } | null };

type Zone = { readonly rule: Rule; readonly changes: readonly Change[] };

const NAME = "(?:<[^>]+>|[A-Za-z]+)";

const CLOCK = "[+-]?\\d+(?::\\d+)?";

const DATE = `M(\\d+)\\.(\\d)\\.(\\d)(?:/(${CLOCK}))?`;

const RULE = new RegExp(`^${NAME}(${CLOCK})(?:${NAME}(${CLOCK})?,${DATE},${DATE})?$`, "u");

function seconds(clock: string): number {
  const [hours = "0", minutes = "0"] = clock.replace(/^[+-]/u, "").split(":");

  return (clock.startsWith("-") ? -1 : 1) * (Number(hours) * 3600 + Number(minutes) * 60);
}

const dayOf = (month = "", week = "", weekday = "", time = "2"): Day => ({ month: Number(month), week: Number(week), weekday: Number(weekday), time: seconds(time) });

function parseRule(text: string): Rule {
  const parts = RULE.exec(text);

  if (parts === null) throw new Error(`a zone rule the launcher does not read: ${text}`);
  const [, standard = "0", summer, startMonth, startWeek, startWeekday, startTime, endMonth, endWeek, endWeekday, endTime] = parts;
  const offset = -seconds(standard);

  if (startMonth === undefined) return { standard: offset, summer: null };

  return {
    standard: offset,
    summer: {
      offset: summer === undefined ? offset + 3600 : -seconds(summer),
      start: dayOf(startMonth, startWeek, startWeekday, startTime),
      end: dayOf(endMonth, endWeek, endWeekday, endTime),
    },
  };
}

/** The local midnight that starts the n-th weekday of a month, as if it were UTC; week 5 is the last one. */
function midnight(year: number, day: Day): number {
  const first = Date.UTC(year, day.month - 1, 1) / 1000;
  const length = (Date.UTC(year, day.month, 1) / 1000 - first) / DAY;
  const firstWeekday = (((first / DAY + 4) % 7) + 7) % 7;
  let date = ((day.weekday - firstWeekday + 7) % 7) + (day.week - 1) * 7;

  while (date >= length) date -= 7;

  return first + date * DAY;
}

function ruleOffset(rule: Rule, instant: number): number {
  const { standard, summer } = rule;

  if (summer === null) return standard;
  const year = new Date(instant * 1000).getUTCFullYear();
  let latest: Change = { at: Number.NEGATIVE_INFINITY, offset: standard };

  for (const each of [year - 1, year, year + 1]) {
    const changes = [
      { at: midnight(each, summer.start) + summer.start.time - standard, offset: summer.offset },
      { at: midnight(each, summer.end) + summer.end.time - summer.offset, offset: standard },
    ];

    for (const change of changes) {
      if (change.at <= instant && change.at >= latest.at) latest = change;
    }
  }

  return latest.offset;
}

const parsed = new Map<string, Zone>();

function zoneOf(id: string): Zone | undefined {
  const known = parsed.get(id);

  if (known !== undefined) return known;
  const index = NAMES.get(id);
  const entry = index === undefined ? undefined : ZONES[index];

  if (entry === undefined) return undefined;
  const [rule = "", list = ""] = entry.split("|");

  const changes = list === "" ? [] : list.split(",").map((change) => {
    const [at = "0", offset = "0"] = change.split(":");

    return { at: Number(at), offset: Number(offset) };
  });

  const zone = { rule: parseRule(rule), changes };

  parsed.set(id, zone);

  return zone;
}

function offsetOf(zone: Zone, instant: number): number {
  const last = zone.changes.at(-1);

  if (last === undefined || instant >= last.at) return ruleOffset(zone.rule, instant);

  return zone.changes.findLast((change) => change.at <= instant)?.offset ?? zone.changes[0]?.offset ?? 0;
}

/** Seconds east of UTC in a zone of the table, or null for an unknown zone or a time before the table starts. */
export function offsetAt(id: string, instant: number): number | null {
  const zone = zoneOf(id);

  return zone === undefined || instant < FROM ? null : offsetOf(zone, instant);
}

/**
 * The instant a clock in the zone shows `wall` (the local time, as if it were UTC). A time that happens twice is the first
 * one; a time the clocks skip counts with the offset from before the change, so 2:30 on the spring change day is 3:30.
 */
export function instantOf(id: string, wall: number): number | null {
  const before = offsetAt(id, wall - DAY);
  const after = offsetAt(id, wall + DAY);

  if (before === null || after === null) return null;
  const valid = [wall - before, wall - after].filter((instant) => offsetAt(id, instant) === wall - instant);

  return valid.length === 0 ? wall - before : Math.min(...valid);
}

/**
 * One meaning for each abbreviation, and it means that city's clock in summer and in winter: "pst" in July is the time in
 * Los Angeles then. `gmt` and `utc` are UTC itself, `bst` is London, `ist` is India, `cst` is Chicago.
 */
const ABBREVIATIONS =
  "utc=Etc/UTC gmt=Etc/UTC est=America/New_York edt=America/New_York et=America/New_York cst=America/Chicago cdt=America/Chicago " +
  "ct=America/Chicago mst=America/Denver mdt=America/Denver mt=America/Denver pst=America/Los_Angeles pdt=America/Los_Angeles " +
  "pt=America/Los_Angeles akst=America/Anchorage akdt=America/Anchorage hst=Pacific/Honolulu ast=America/Halifax " +
  "brt=America/Sao_Paulo art=America/Argentina/Buenos_Aires bst=Europe/London wet=Europe/Lisbon west=Europe/Lisbon " +
  "cet=Europe/Paris cest=Europe/Paris eet=Europe/Athens eest=Europe/Athens msk=Europe/Moscow gst=Asia/Dubai pkt=Asia/Karachi " +
  "ist=Asia/Kolkata ict=Asia/Bangkok hkt=Asia/Hong_Kong sgt=Asia/Singapore awst=Australia/Perth jst=Asia/Tokyo kst=Asia/Seoul " +
  "acst=Australia/Adelaide aest=Australia/Sydney aedt=Australia/Sydney nzst=Pacific/Auckland nzdt=Pacific/Auckland";

/** Large cities that have no zone of their own. */
const OTHER_CITIES = {
  "America/New_York": "ny|nyc|washington|washington dc|boston|philadelphia|miami|atlanta",
  "America/Los_Angeles": "la|sf|san francisco|san diego|san jose|seattle|portland|las vegas",
  "America/Chicago": "dallas|houston|austin|minneapolis|new orleans",
  "America/Denver": "salt lake city",
  "America/Toronto": "ottawa|montreal",
  "America/Sao_Paulo": "rio|rio de janeiro|brasilia",
  "Europe/London": "manchester|edinburgh|glasgow",
  "Europe/Berlin": "munich|hamburg|frankfurt|cologne",
  "Europe/Zurich": "geneva|bern",
  "Europe/Madrid": "barcelona|valencia",
  "Europe/Rome": "milan|naples",
  "Europe/Moscow": "st petersburg|saint petersburg",
  "Asia/Kolkata": "mumbai|delhi|new delhi|bangalore|bengaluru|hyderabad|chennai|pune",
  "Asia/Shanghai": "beijing|shenzhen|guangzhou",
  "Asia/Tokyo": "osaka|kyoto",
  "Asia/Ho_Chi_Minh": "saigon|hanoi",
  "Australia/Melbourne": "canberra",
} satisfies Readonly<Record<string, string>>;

function places(): ReadonlyMap<string, string> {
  const map = new Map<string, string>();

  // The later of two entries with one name wins: abbreviations and the large cities over the names of the zones.
  for (const id of NAMES.keys()) map.set(fold(id).replaceAll("_", " "), id);

  for (const id of NAMES.keys()) {
    if (/^(Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific)\//u.test(id)) map.set(fold(id.slice(id.lastIndexOf("/") + 1)).replaceAll("_", " "), id);
  }

  for (const [id, cities] of Object.entries(OTHER_CITIES)) {
    for (const city of cities.split("|")) map.set(city, id);
  }

  for (const pair of ABBREVIATIONS.split(" ")) {
    const [short = "", id = ""] = pair.split("=");

    map.set(short, id);
  }

  return map;
}

let known: ReadonlyMap<string, string> | undefined;

export function zoneNamed(place: string): string | undefined {
  known ??= places();

  return known.get(fold(place).trim().replaceAll(/[\s_]+/gu, " "));
}

const cityOf = (id: string): string => id.slice(id.lastIndexOf("/") + 1).replaceAll("_", " ");

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const clockOf = (wall: number): string => {
  const minutes = Math.floor((((wall % DAY) + DAY) % DAY) / 60);

  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
};

/** How the day of a local time differs from the user's today, or "" when it is today. */
function dayName(wall: number, today: number): string {
  const days = Math.floor(wall / DAY) - Math.floor(today / DAY);

  if (days === 0) return "";

  if (Math.abs(days) === 1) return days > 0 ? " tomorrow" : " yesterday";
  const date = new Date(wall * 1000);

  return ` on ${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}

const TIME_IN = /^time\s+(?:in|at)\s+(.+)$/u;

const CONVERT = /^(\d{1,2})(?::(\d\d))?\s*(am|pm)?(?:\s+(.+?))??\s+(?:in|to)\s+(.+)$/u;

/** Seconds after midnight. A number alone is not a time: it needs minutes or am or pm. */
function timeOfDay(hour: string, minute: string | undefined, half: string | undefined): number | null {
  const hours = Number(hour);
  const minutes = Number(minute ?? "0");
  const valid = half === undefined ? minute !== undefined && hours < 24 : hours >= 1 && hours <= 12;

  if (!valid || minutes > 59) return null;
  const inDay = half === undefined ? hours : (hours % 12) + (half === "pm" ? 12 : 0);

  return inDay * 3600 + minutes * 60;
}

/** The instant now, in seconds, and the user's offset from UTC in seconds. */
type Moment = { readonly instant: number; readonly local: number };

const answer = (copy: string, shown: string): Written => ({ copy, shown });

function timeIn(place: string, now: Moment): Written | null {
  const id = zoneNamed(place);
  const offset = id === undefined ? null : offsetAt(id, now.instant);

  if (id === undefined || offset === null) return null;
  const wall = now.instant + offset;

  return answer(clockOf(wall), `${clockOf(wall)}${dayName(wall, now.instant + now.local)} in ${cityOf(id)}`);
}

/** A clock time on today's date in the source place (the user's own without one): that local time, and its instant. */
function onClockOf(source: string | undefined, time: number, now: Moment): { readonly wall: number; readonly instant: number } | null {
  const offset = source === undefined ? now.local : offsetAt(source, now.instant);

  if (offset === null) return null;
  const wall = Math.floor((now.instant + offset) / DAY) * DAY + time;
  const instant = source === undefined ? wall - now.local : instantOf(source, wall);

  return instant === null ? null : { wall, instant };
}

function convert(time: number, from: string | undefined, to: string, now: Moment): Written | null {
  const target = zoneNamed(to);
  const source = from === undefined ? undefined : zoneNamed(from);

  if (target === undefined || (from !== undefined && source === undefined)) return null;
  const moment = onClockOf(source, time, now);
  const offset = moment === null ? null : offsetAt(target, moment.instant);

  if (moment === null || offset === null) return null;
  const there = moment.instant + offset;
  const origin = source === undefined ? "here" : `in ${cityOf(source)}`;

  return answer(clockOf(there), `${clockOf(there)}${dayName(there, now.instant + now.local)} in ${cityOf(target)} (${clockOf(moment.wall)} ${origin})`);
}

/** "time in london", "3pm pst in tokyo", "9:30 berlin to ny", "3pm in tokyo" (from the user's own clock). */
export function zones(text: string, now: Moment): Written | null {
  const question = fold(text).trim().replaceAll(/\s+/gu, " ");
  const asked = TIME_IN.exec(question)?.[1];

  if (asked !== undefined) return timeIn(asked, now);
  const parts = CONVERT.exec(question);

  if (parts === null) return null;
  const [, hour = "", minute, half, from, to = ""] = parts;
  const time = timeOfDay(hour, minute, half);

  return time === null ? null : convert(time, from, to, now);
}
