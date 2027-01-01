/** Rows 47 and 48: how the generators fetch a pinned file, against a server of our own. */
import { afterAll, expect, test } from "bun:test";

import { download } from "../../../tools/zones/pinned.ts";

const BODY = "pinned bytes";

const SHA256 = new Bun.CryptoHasher("sha256").update(BODY).digest("hex");

const hits = new Map<string, number>();

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname;
    const hit = (hits.get(path) ?? 0) + 1;

    hits.set(path, hit);

    if (path === "/down" || (path === "/flaky" && hit < 3)) return new Response("no", { status: 503 });

    return new Response(path === "/wrong" ? "other bytes" : BODY);
  },
});

afterAll(() => server.stop(true));

const pinAt = (path: string) => ({ version: "1", url: `http://127.0.0.1:${server.port}${path}`, sha256: SHA256 });

const pauses: number[] = [];

const wait = async (ms: number): Promise<void> => {
  pauses.push(ms);
};

test("[download-retried]", async () => {
  expect((await download("flaky", pinAt("/flaky"), wait)).toString()).toBe(BODY);
  expect([hits.get("/flaky"), pauses.splice(0)]).toEqual([3, [1000, 2000]]);
  await expect(download("down", pinAt("/down"), wait)).rejects.toThrow("HTTP 503");
  expect([hits.get("/down"), pauses.splice(0)]).toEqual([4, [1000, 2000, 4000]]);
});

test("[download-wrong-hash]", async () => {
  await expect(download("wrong", pinAt("/wrong"), wait)).rejects.toThrow('SHA-256 mismatch for "wrong"');
  expect([hits.get("/wrong"), pauses.splice(0)]).toEqual([1, []]);
});
