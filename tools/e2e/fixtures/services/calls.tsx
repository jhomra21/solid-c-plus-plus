import { render, service } from "@scx/solid";
import type { JsonValue, ServiceCall } from "@scx/solid";

import { file, other, outcome, report, test, testframe } from "./shared.ts";

/** Every case that only needs JS and the services, one after the other in one window. services.test.ts checks what each reports. */

const MIB = 1024 * 1024;

async function order(): Promise<JsonValue> {
  const settled: number[] = [];
  let wrong = 0;

  await Promise.all(
    Array.from({ length: 1000 }, async (_, index) => {
      const answer = await (index % 2 === 0 ? test : other).echo(index);

      settled.push(index);

      if (answer !== index) wrong += 1;
    }),
  );

  const inOrder = (rest: number): boolean => settled.filter((index) => index % 2 === rest).every((index, at) => index === at * 2 + rest);

  return { settled: settled.length, wrong, test: inOrder(0), other: inOrder(1) };
}

async function badAnswer(): Promise<JsonValue> {
  const largest = await test.bytes(MIB);

  return {
    throws: await outcome(test.throws()),
    largest: largest.length,
    tooLarge: await outcome(test.bytes(MIB + 1)),
    text: await outcome(test.unprintable("text")),
    number: await outcome(test.unprintable("number")),
    nesting: await outcome(test.unprintable("nesting")),
    message: await outcome(test.unprintable("message")),
    own: await outcome(test.fails("own-code", "why")),
    next: await outcome(test.echo()),
  };
}

async function flood(): Promise<JsonValue> {
  // No answer can come before this function gives up the thread, so the count is exact.
  const many = Array.from({ length: 1025 }, () => outcome(test.echo()));
  const codes = await Promise.all(many);

  // The JSON around one text is ["..."], four bytes.
  const sized = (text: string): Promise<string> => outcome(test.echo(text));
  const letters = { fits: await sized("x".repeat(MIB - 4)), over: await sized("x".repeat(MIB - 3)) };
  const wide = { fits: await sized("é".repeat(MIB / 2 - 2)), over: await sized("é".repeat(MIB / 2 - 1)) };

  const answers = Array.from({ length: 17 }, () => outcome(test.bytes(MIB)));

  // The frame thread takes nothing until the worker has put all of them in. These two find the outbox full as well.
  await Promise.all([outcome(test.say("flooded")), outcome(testframe.hold("flooded"))]);

  return { taken: codes.slice(0, 1024).every((code) => code === "ok"), last: codes[1024] ?? "", letters, wide, answers: await Promise.all(answers), next: await outcome(test.echo()) };
}

async function unknown(): Promise<JsonValue> {
  const nobody = service<{ ask(): ServiceCall<string> }>("nobody", ["ask"]);
  const nothing = service<{ ask(): ServiceCall<string> }>("test", ["ask"]);

  return [await outcome(nobody.ask()), await outcome(nothing.ask())];
}

async function thenable(): Promise<JsonValue> {
  const same = (await Promise.resolve(test)) === test;
  let refused = "";

  try {
    service<{ then(): ServiceCall<string> }>("test", ["then"]);
  } catch (error) {
    refused = error instanceof TypeError ? "TypeError" : String(error);
  }

  return { same, refused };
}

/** The same methods for an app that gives them what they do not take. */
const careless = service<{ echo(value: bigint): ServiceCall<JsonValue>; sleep(time: string): ServiceCall<boolean> }>("test", ["echo", "sleep"]);

async function badArguments(): Promise<JsonValue> {
  const cycle: { [member: string]: JsonValue } = {};

  cycle["self"] = cycle;

  return {
    big: await outcome(careless.echo(1n)),
    cycle: await outcome(test.echo(cycle)),
    surrogate: await outcome(test.echo("\ud800")),
    wrongType: await outcome(careless.sleep("soon")),
    hugeTime: await outcome(test.sleep(1e100)),
    hugeCount: await outcome(test.bytes(1e100)),
    next: await outcome(test.echo()),
  };
}

function nested(depth: number): JsonValue {
  let value: JsonValue = 1;

  for (let at = 0; at < depth; at += 1) value = [value];

  return value;
}

async function echo(): Promise<JsonValue> {
  const values: readonly JsonValue[] = [
    "", 'a "quoted" \\ line\nand \t tab \u0001 \u007f', "é 漢字 😀 \u2028", 0, -1, 0.1, 1e21, 1e-7, 5e-324, Number.MAX_VALUE, Number.MAX_SAFE_INTEGER,
    true, false, null, [], {}, [[], {}], { a: { b: [1, "2", null] }, "": 0, 'k"': 1 }, nested(50),
  ];

  const wrong: string[] = [];

  for (const value of values) {
    const back = JSON.stringify(await test.echo(value));

    if (back !== JSON.stringify(value)) wrong.push(`${JSON.stringify(value)} came back as ${back}`);
  }

  return wrong;
}

/** A million bytes of JSON with the short escapes, which is over the limit with any longer ones. */
async function escapes(): Promise<JsonValue> {
  const text = "\b\t\n\f\r".repeat(100_000);

  return (await test.echo(text)) === text;
}

async function cancel(): Promise<JsonValue> {
  const running = test.sleep(50_000, "asleep");
  const queued = test.append(file("cancelled.txt"), "x");
  const after = test.echo("after");
  // Listened to before the cancel: a failed promise with no listener is an uncaught error.
  const codes = [running, queued, after].map(outcome);

  // The worker is inside the sleep now, and the two calls wait behind it.
  await testframe.hold("asleep");
  // The waiting one first: once the sleep ends, the worker takes the next call at once.
  queued.cancel();
  queued.cancel();
  running.cancel();
  const answered = test.echo("kept");
  const kept = await answered;

  answered.cancel();

  const [first, second, third] = await Promise.all(codes);

  return { running: first ?? "", queued: second ?? "", after: third ?? "", kept, again: await outcome(answered) };
}

async function timeout(): Promise<JsonValue> {
  const held = test.hold("let-go");
  const queued = test.echo("queued");
  const first = await outcome(held);
  const busy = await outcome(test.echo());

  await testframe.say("let-go");
  const waited = await queued;

  return { first, busy, waited, after: await outcome(test.echo()) };
}

async function frameLane(): Promise<JsonValue> {
  console.log("lane: before the call");
  const call = testframe.print("lane: in the method");

  console.log("lane: after the call");

  return { answer: await call, throws: await outcome(testframe.throws()) };
}

/** A small generator with a fixed start, so every run makes the same calls. */
function numbers(seed: number): (below: number) => number {
  let state = seed;

  return (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;

    return Math.floor((state / 2 ** 32) * below);
  };
}

async function settles(): Promise<JsonValue> {
  const pick = numbers(1);
  const counts: { [code: string]: number } = {};
  let settled = 0;

  const count = async (call: Promise<JsonValue>): Promise<void> => {
    const code = await outcome(call);

    settled += 1;
    counts[code] = (counts[code] ?? 0) + 1;
  };

  const makers = [
    () => test.echo(1),
    () => other.echo("x"),
    () => testframe.echo(null),
    () => test.sleep(1),
    () => test.throws(),
  ];

  const waiting: Promise<void>[] = [];
  let made = 0;

  for (let round = 0; round < 60; round += 1) {
    const calls = Array.from({ length: 10 }, () => (makers[pick(makers.length)] ?? (() => test.echo()))());

    made += calls.length;
    waiting.push(...calls.map(count));

    // Some are cancelled at once, some when a few answers have come, some after all of theirs.
    if (pick(2) === 0) await testframe.echo();

    for (const call of calls) if (pick(3) === 0) call.cancel();

    if (pick(4) === 0) await waiting.at(-1);
  }

  await Promise.all(waiting);
  const known = ["ok", "cancelled", "internal"];

  return { made, settled, others: Object.keys(counts).filter((code) => !known.includes(code)), everyKind: known.every((code) => (counts[code] ?? 0) > 0) };
}

const CASES = { order, badAnswer, flood, unknown, thenable, badArguments, echo, escapes, cancel, frameLane, settles, timeout };

async function runAll(): Promise<void> {
  for (const [name, run] of Object.entries(CASES)) report(name, await run());
  report("done", true);
}

render(() => <view key="page" style={{ widthPercent: 100, heightPercent: 100, fill: "#202428" }} />);

void runAll();
