/** The answer row (plans/launcher-l1-design.md, 6.3): one only when the whole text is a question and has an answer. */
import { math } from "./math.ts";
import { units } from "./units.ts";
import { zones } from "./zones.ts";

export type Answer = { readonly kind: "math" | "units" | "zones"; readonly shown: string; readonly copy: string };

/** The moment of the question, so that nothing here reads a clock: milliseconds since 1970, and minutes east of UTC. */
export type Now = { readonly instant: number; readonly offset: number };

export const MAX_QUESTION = 1000;

export function answer(text: string, now: Now): Answer | null {
  if (text.length > MAX_QUESTION) return null;
  const calculated = math(text);

  if (calculated !== null) return { kind: "math", ...calculated };
  const convertedValue = units(text);

  if (convertedValue !== null) return { kind: "units", ...convertedValue };
  const time = zones(text, { instant: Math.floor(now.instant / 1000), local: now.offset * 60 });

  return time === null ? null : { kind: "zones", ...time };
}
