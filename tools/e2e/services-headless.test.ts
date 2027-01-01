/**
 * The service bridge in headless runs: no real service runs there, and the answers come from a --services file (services.test.ts has
 * the list of failures; these are its rows 23 to 25). Output is kept in artifacts/e2e/services-headless/.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { ensureDirectory, flatten, readDump, readText, runExecutable } from "./examples.ts";
import { BACKENDS } from "./js.ts";
import { consoleLines, errorLines, serviceScript } from "./services-run.ts";

const ROOT = join("artifacts", "e2e", "services-headless");
const TIMEOUT_MS = 60_000;

/** A file that answers the fixture's one call, test.echo("hello"). */
const ANSWERS = JSON.stringify({ test: { echo: [{ arguments: ["other"], answer: "wrong" }, { arguments: ["hello"], answer: { from: "the file" } }] } });

describe.each(BACKENDS.map((backend) => [backend.name, backend] as const))("services without a window on %s", (_name, backend) => {
  const folder = join(ROOT, backend.name);
  const bundle = join(folder, "one.js");
  const at = (name: string): string => join(folder, name);

  const write = (name: string, content: string): string => {
    writeFileSync(at(name), content);

    return at(name);
  };

  const run = (args: readonly string[], program = "scx-app") => runExecutable(program, ["--bundle", bundle, ...args], {}, TIMEOUT_MS, backend);

  /** Trees before and after a wait of no time, which is the first that may bring an answer. */
  const script = (label: string): string => write(`${label}.script.json`, JSON.stringify([{ step: "tree", path: at(`${label}-before.json`) }, { step: "wait", ms: 0 }, { step: "tree", path: at(`${label}-after.json`) }]));

  const texts = (name: string): readonly string[] => flatten(readDump(at(name))).flatMap((node) => (node.text === undefined || node.text === "" ? [] : [node.text]));

  beforeAll(async () => {
    ensureDirectory(folder);
    writeFileSync(bundle, await serviceScript("one", folder));
  }, TIMEOUT_MS);

  test("[service-headless-none] with no --services file a call fails with a code, also in an app that has the service", async () => {
    for (const program of ["scx-app", "scx-services-lab"]) {
      const done = await run(["--script", script("none")], program);

      expect(done.code, done.stderr).toBe(0);
      expect(consoleLines(done.stderr)).toEqual(["asked=true", 'label="unavailable"']);
      expect(errorLines(done.stderr)).toEqual([]);
      expect(texts("none-after.json")).toEqual(["unavailable"]);
    }
  }, TIMEOUT_MS);

  test("[service-fixture] the file's answer comes in the wait after the call, and twice the same", async () => {
    const answers = write("answers.json", ANSWERS);
    const trees: string[] = [];

    for (const round of ["first", "second"]) {
      const done = await run(["--services", answers, "--script", script(round)]);

      expect(done.code, done.stderr).toBe(0);
      expect(texts(`${round}-before.json`)).toEqual(["asked"]);
      expect(texts(`${round}-after.json`)).toEqual(['{"from":"the file"}']);
      trees.push(readText(at(`${round}-before.json`)) + readText(at(`${round}-after.json`)));
    }

    expect(trees[1]).toBe(trees[0]);
  }, TIMEOUT_MS);

  test("[service-fixture] the file can give a failure, and a call it does not know fails with a code", async () => {
    const cases: readonly (readonly [string, string, string])[] = [
      ["failure.json", '{"test":{"echo":{"error":{"code":"no-disk","message":"the disk is full"}}}}', "no-disk"],
      ["strange.json", '{"test":{"echo":{"arguments":["other"],"answer":1}}}', "no_fixture"],
      ["nobody.json", "{}", "unknown_service"],
      ["nothing.json", '{"test":{}}', "unknown_method"],
    ];

    for (const [file, content, code] of cases) {
      const done = await run(["--services", write(file, content), "--script", script("codes")]);

      expect(done.code, done.stderr).toBe(0);
      expect(texts("codes-after.json")).toEqual([code]);
    }
  }, TIMEOUT_MS);

  /** What a fixture of its own reported, with the answers of `content`. */
  const outcomes = async (name: string, content: string): Promise<(report: string) => string | undefined> => {
    const own = write(`${name}.js`, await serviceScript(name, folder));
    const done = await runExecutable("scx-app", ["--bundle", own, "--services", write(`${name}.json`, content), "--script", script(name)], {}, TIMEOUT_MS, backend);

    expect(done.code, done.stderr).toBe(0);

    return (report) => consoleLines(done.stderr).find((line) => line.startsWith(`${report}=`))?.slice(report.length + 1);
  };

  const LARGE = JSON.stringify({ test: { bytes: { answer: "x".repeat(1024 * 1024 - 2) }, echo: { answer: true } } });

  test("[service-fixture-full] sixteen answers of 1 MiB can wait and no more, as in a window", async () => {
    expect(JSON.parse((await outcomes("limits", LARGE))("answers") ?? "null")).toEqual([...Array.from({ length: 16 }, () => "ok"), "answers_full"]);
  }, TIMEOUT_MS);

  test("[service-short-escapes] arguments inside the limit are never too long for the file's", async () => {
    expect((await outcomes("limits", LARGE))("escapes")).toBe('"ok"');
  }, TIMEOUT_MS);

  test("[service-id-reused] the host takes only an id larger than the last one", async () => {
    expect(JSON.parse((await outcomes("reused", ANSWERS))("taken") ?? "null")).toEqual(["0", "TypeError", "TypeError", "0"]);
  }, TIMEOUT_MS);

  test("[services-flag] a file that is missing or wrong ends the run before the app starts, and says where", async () => {
    const wrong: readonly (readonly [string, string])[] = [
      [at("not-there.json"), "cannot read the file"],
      [write("not-json.json", "{\n  nope"), "line 2"],
      [write("list.json", "[]"), "an object of services"],
      [write("member.json", '{"test":{"echo":{"answer":1,"anwser":2}}}'), 'test.echo: unknown member "anwser"'],
      [write("no-answer.json", '{"test":{"echo":[{"answer":1},{}]}}'), "test.echo, answer 2"],
      [write("bad-error.json", '{"test":{"echo":{"error":"x"}}}'), "test.echo"],
    ];

    for (const [file, message] of wrong) {
      const done = await run(["--services", file, "--tree", at("never.json")]);

      expect(done.code, message).toBe(2);
      expect(done.stderr).toContain(message);
      expect(consoleLines(done.stderr)).toEqual([]);
    }
  }, TIMEOUT_MS);

  test("[services-flag] a window and a C++ app refuse the flag", async () => {
    const answers = write("flag.json", ANSWERS);
    const windowed = await run(["--services", answers, "--exit-after-ms", "1"]);
    const native = await runExecutable("scx-hello", ["--services", answers, "--tree", at("never.json")], {}, TIMEOUT_MS, backend);

    expect(windowed.code).toBe(2);
    expect(windowed.stderr).toContain("--services applies to headless runs only");
    expect(native.code).toBe(2);
    expect(native.stderr).toContain("--services applies to JS apps only");
  }, TIMEOUT_MS);
});
