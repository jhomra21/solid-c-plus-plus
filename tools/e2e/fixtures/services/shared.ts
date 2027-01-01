import { ServiceError, service } from "@scx/solid";
import type { JsonValue, ServiceCall } from "@scx/solid";

/** The services of scx-services-lab (engine/services/lab/test_services.cc), and how the fixtures report to the tests. */

type Test = {
  echo(value?: JsonValue): ServiceCall<JsonValue>;
  /** Says `name` when it starts. */
  sleep(ms: number, name?: string): ServiceCall<boolean>;
  hang(): ServiceCall<never>;
  /** Says `started`, then waits for say(name), and does not hear a cancel. Its time limit is one second. */
  hold(name: string, started?: string): ServiceCall<string>;
  say(name: string): ServiceCall<boolean>;
  waitFile(path: string): ServiceCall<boolean>;
  append(path: string, text: string): ServiceCall<boolean>;
  /** Leaves an object on the service thread whose destructor takes that long. */
  leaves(ms: number): ServiceCall<boolean>;
  throws(): ServiceCall<never>;
  fails(code: string, message: string): ServiceCall<never>;
  bytes(count: number): ServiceCall<string>;
  unprintable(kind: "text" | "number" | "nesting" | "message"): ServiceCall<never>;
};

type TestFrame = Pick<Test, "echo" | "hold" | "say" | "throws"> & { print(text: string): ServiceCall<string> };

export const test = service<Test>("test", ["echo", "sleep", "hang", "hold", "say", "waitFile", "append", "leaves", "throws", "fails", "bytes", "unprintable"]);

export const other = service<Pick<Test, "echo">>("other", ["echo"]);

export const testframe = service<TestFrame>("testframe", ["echo", "hold", "say", "throws", "print"]);

/** A file of the run's own folder, which services-run.ts names in front of the script. */
export function file(name: string): string {
  // SAFETY: services-run.ts sets it for every script it starts.
  return `${(globalThis as { readonly scxTestFolder?: string }).scxTestFolder ?? "."}/${name}`;
}

/** "ok", or the code the call failed with. */
export async function outcome(call: Promise<JsonValue>): Promise<string> {
  try {
    await call;

    return "ok";
  } catch (error) {
    return error instanceof ServiceError ? error.code : `not a ServiceError: ${String(error)}`;
  }
}

/** One line that services-run.ts reads back. */
export function report(name: string, value: JsonValue): void {
  console.log(`${name}=${JSON.stringify(value)}`);
}
