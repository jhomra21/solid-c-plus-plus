/** The longest-running questions of at most 1,000 characters that could be constructed: measured by measure.ts. */
import { MAX_QUESTION } from "../core/answers/answer.ts";

/** `head`, then as many terms as fit before `tail`. */
function filled(head: string, term: (index: number) => string, tail = ""): string {
  let text = head;

  for (let index = 0; text.length + term(index).length + tail.length <= MAX_QUESTION; index += 1) text += term(index);

  return text + tail;
}

const repeated = (head: string, term: string, tail = ""): string => filled(head, () => term, tail);

function primes(count: number): number[] {
  const found: number[] = [];

  for (let next = 2; found.length < count; next += 1) if (found.every((prime) => next % prime !== 0)) found.push(next);

  return found;
}

const PRIMES = primes(400);

const COPRIME = ["+2^-999", "+3^-630", "+5^-430", "+7^-356"];

export const WORST_QUESTIONS: readonly (readonly [string, string])[] = [
  ["ordinary: 10 km to mi", "10 km to mi"],
  ["ordinary: 1.005^360*200000", "1.005^360*200000"],
  ["sqrt of 1023 bits", repeated("sqrt(2)", "+sqrt(2^1023-1)")],
  ["round of 1023 bits", repeated("1", "+round(2^1023/3)")],
  ["powers of 2 added", repeated("1", "+2^1023")],
  ["long fractions", repeated("1", "+0." + "3".repeat(300))],
  ["sum within the allowance, then ones", filled("3^-640+7^-360+2^-999", () => "+1")],
  ["units of a long sum", repeated("", "1/7+", "1 km to mi")],
  ["ordinary: 3pm pst in tokyo", "3pm pst in tokyo"],
  ["sum of 7^1400/3^2500", repeated("(7^1400/3^2500)", "+7^1400/3^2500")],
  ["sum of 7^360/3^640", repeated("(7^360/3^640)", "+7^360/3^640")],
  ["sum of 7^90/3^160", repeated("(7^90/3^160)", "+7^90/3^160")],
  ["sum of coprime powers", filled("1", (index) => COPRIME[index % COPRIME.length] ?? "")],
  ["sum of coprime powers to 255 bits", filled("1", (index) => ["+2^-254", "+3^-160", "+5^-109", "+7^-90"][index % 4] ?? "")],
  ["product of big quotients", repeated("1", "*(2^250+1)/(3^157+1)")],
  ["sum of 1/p", filled("1/2", (index) => `+1/${PRIMES[index + 1]}`)],
  ["sum of p/q, big primes", filled("1/1000003", (index) => `+1/${1000003 + 2 * index}`)],
  ["decimals times decimals", repeated("1.0000001", "*1.0000001")],
  ["sqrt of big numbers", repeated("sqrt(2)", "+sqrt(2^255-19)")],
  ["round of big quotients", repeated("1", "+round(3^150/7^80)")],
  ["500 ones added", repeated("1", "+1")],
  ["990 minus signs", `${"-".repeat(997)}1+1`],
  ["500 e multiplied", repeated("e", "*e")],
  ["percent of percent", repeated("", "50%of ", "1")],
  ["power tower", repeated("9", "^9")],
  ["one number of 998 digits", `${"9".repeat(998)}+1`],
  ["one decimal of 995 digits", `0.${"1".repeat(995)}+1`],
  ["thousands separators", repeated("1", ",000", "+1")],
  ["spaces inside a sum", `1${" ".repeat(997)}+1`],
  ["words before a unit question", repeated("5 ", "a ", " to cm")],
  ["980 digits and a unit", repeated("", "1", " km to cm")],
  ["480 closing parentheses and a unit", repeated("", "1)", " km to cm")],
  ["units all the way", repeated("1 ", "m ", "to cm")],
  ["spaces inside a unit", `5 fl${" ".repeat(985)}oz to ml`],
  ["unit question of accents", repeated("1 ", "é", " to m")],
  ["long target unit", repeated("5 km to ", "x")],
  ["repeated in", repeated("5", " in", " cm")],
  ["time in, and in again", repeated("3pm ", "in ", "tokyo")],
  ["time in a long word", repeated("time in ", "a")],
  ["time in a long accented word", repeated("time in ", "é")],
  ["time in spaces", repeated("time in a", " ", "b")],
  ["long word, a name", repeated("", "é")],
];
