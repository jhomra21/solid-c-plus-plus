import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Drives a Chromium-based browser over the Chrome DevTools Protocol with nothing but Bun: spawn the browser with a debugging
 * port, find the page's WebSocket URL on that port's HTTP endpoint, and send JSON messages. The measurement needs about six
 * protocol calls (open a page, evaluate, bring it to front, read the GPU info), so a protocol client library
 * (puppeteer-core is 3 MB and a new dependency) would add more than it saves, and the page logic is in the page itself.
 *
 * Ways this can fail, each with its own message:
 *  1. no browser is found: the message lists the places looked at and says to set SCX_BROWSER.
 *  2. the browser starts but never writes its debugging port, or the port never answers: says which, after 30 s or when the process ends.
 *  3. an evaluation throws in the page: the exception text and line are in the error.
 *  4. the page navigates away or the browser dies mid-run: the pending call rejects when the socket closes.
 *  5. the port asked for is taken, and the harness drives the browser that holds it: no port is asked for. The browser picks a
 *     free one and writes it into the profile that this launch made.
 *  6. a page never gets ready, or a call never gets a reply: the report (tools/tear/README.md, S1 to S7) says what the page
 *     asked for and logged, where it is, and which browsers run.
 *  7. an extension the browser ships with aborts a page's request (Helium's uBlock Origin does, while it starts): launch
 *     turns every extension off before it returns.
 */

export type BrowserCandidate = { readonly name: string; readonly path: string };

function helium(): BrowserCandidate[] {
  if (process.platform === "darwin") {
    const app = join("Helium.app", "Contents", "MacOS", "Helium");

    return [join("/Applications", app), join(homedir(), "Applications", app)].map((path) => ({ name: "Helium", path }));
  }

  return [{ name: "Helium", path: join(Bun.env["LOCALAPPDATA"] ?? "", "imput", "Helium", "Application", "chrome.exe") }];
}

function system(): BrowserCandidate[] {
  return ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"].map((path) => ({ name: "system Chromium", path }));
}

/** SCX_BROWSER first, then the installed Helium (Windows or macOS), then a system Chromium on Linux (the CI runner's). No browser is ever downloaded. */
export function findBrowser(): BrowserCandidate {
  const named = Bun.env["SCX_BROWSER"];
  const candidates: BrowserCandidate[] = [...(named === undefined ? [] : [{ name: "SCX_BROWSER", path: named }]), ...helium(), ...system()];
  const found = candidates.find((candidate) => existsSync(candidate.path));

  if (found === undefined) {
    throw new Error(`no Chromium browser found. Looked at: ${candidates.map((candidate) => candidate.path).join(", ")}. Set SCX_BROWSER to the path of a Chromium-based browser executable.`);
  }

  return found;
}

type Pending = { readonly resolve: (value: string) => void; readonly reject: (error: Error) => void };

type CdpParams = {
  readonly url?: string;
  readonly expression?: string;
  readonly awaitPromise?: boolean;
  readonly returnByValue?: boolean;
  readonly source?: string;
  readonly urls?: readonly string[];
  readonly width?: number;
  readonly height?: number;
  readonly deviceScaleFactor?: number;
  readonly mobile?: boolean;
  readonly type?: string;
  readonly x?: number;
  readonly y?: number;
  readonly button?: string;
  readonly clickCount?: number;
};

type EventParams = {
  readonly type?: string;
  readonly args?: readonly { readonly value?: string | number | boolean; readonly description?: string }[];
  readonly exceptionDetails?: object;
  readonly requestId?: string;
  readonly request?: { readonly url: string };
  readonly response?: { readonly url: string; readonly status: number };
  readonly errorText?: string;
  readonly frame?: { readonly url: string; readonly parentId?: string };
};

type CdpMessage = {
  readonly id?: number;
  readonly result?: object;
  readonly error?: { readonly message: string };
  readonly method?: string;
  readonly params?: EventParams;
};

type EvaluateReply = { readonly result?: { readonly value?: string }; readonly exceptionDetails?: object };

/** A call that has had no reply for this long prints the report once. It does not end the call: the caller's own limit does. */
const SLOW_CALL_MS = 90_000;
const SEEN_LINES = 200;
const PROBE_MS = 3000;

type Heard = { readonly params: EventParams; readonly open: Map<string, string>; readonly record: (line: string) => void };

/** The page events a report is made of. A request stays in `open` until it ends, so a stalled one shows. */
const EVENTS = new Map<string, (heard: Heard) => void>([
  ["Network.requestWillBeSent", ({ params, open }) => void open.set(params.requestId ?? "", params.request?.url ?? "")],
  ["Network.loadingFinished", ({ params, open }) => void open.delete(params.requestId ?? "")],
  ["Network.loadingFailed", ({ params, open, record }) => {
    const id = params.requestId ?? "";

    record(`request failed: ${open.get(id) ?? id}: ${params.errorText ?? ""}`);
    open.delete(id);
  }],
  ["Network.responseReceived", ({ params, record }) => record(`response ${params.response?.status ?? 0} ${params.response?.url ?? ""}`)],
  ["Runtime.consoleAPICalled", ({ params, record }) => {
    const text = (params.args ?? []).map((arg) => String(arg.value ?? arg.description ?? "")).join(" ");

    record(`console.${params.type ?? "log"}: ${text}`);
  }],
  ["Runtime.exceptionThrown", ({ params, record }) => record(`exception: ${JSON.stringify(params.exceptionDetails)}`)],
  ["Page.frameNavigated", ({ params, record }) => {
    if (params.frame?.parentId === undefined) record(`navigated to ${params.frame?.url ?? ""}`);
  }],
  ["Inspector.targetCrashed", ({ record }) => record("the renderer crashed")],
]);

export class Cdp {
  /** What the browser side says about itself, set by whoever opened the tab. */
  describeBrowser: () => Promise<string> = async () => "";
  private readonly seen: string[] = [];
  private readonly open = new Map<string, string>();
  private readonly socket: WebSocket;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => this.onMessage(String(event.data)));
    socket.addEventListener("close", () => {
      for (const entry of this.pending.values()) entry.reject(new Error("the browser closed the DevTools connection"));
      this.pending.clear();
    });
  }

  static connect(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);

      socket.addEventListener("open", () => resolve(new Cdp(socket)));
      socket.addEventListener("error", () => reject(new Error(`cannot open ${url}`)));
    });
  }

  private onMessage(text: string): void {
    const message: CdpMessage = JSON.parse(text);

    if (message.id === undefined) {
      this.note(message.method ?? "", message.params ?? {});

      return;
    }

    const entry = this.pending.get(message.id);

    this.pending.delete(message.id);

    if (message.error !== undefined) entry?.reject(new Error(message.error.message));
    else entry?.resolve(JSON.stringify(message.result ?? {}));
  }

  private record(line: string): void {
    this.seen.push(`${new Date().toISOString().slice(11, 23)} ${line}`);

    if (this.seen.length > SEEN_LINES) this.seen.shift();
  }

  private note(method: string, params: EventParams): void {
    EVENTS.get(method)?.({ params, open: this.open, record: (line) => this.record(line) });
  }
  /** Where the page is, asked with a short limit, since the page may be the thing that hangs. */
  private async location(): Promise<string> {
    const expired = Promise.withResolvers<string>();
    const timer = setTimeout(() => expired.resolve("no reply from the page"), PROBE_MS);
    const asked = this.send("Runtime.evaluate", { expression: "location.href + ' ' + document.readyState + ' ' + document.visibilityState + ' scxReady ' + typeof globalThis.scxReady", returnByValue: true });

    try {
      return await Promise.race([asked, expired.promise]);
    } catch (error) {
      return String(error);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Everything a stalled page or call leaves to look at. */
  async report(): Promise<string> {
    return [
      `page: ${await this.location()}`,
      `requests with no end: ${[...this.open.values()].join(" ") || "none"}`,
      "what the page did:",
      ...this.seen,
      await this.describeBrowser(),
    ].join("\n  ");
  }

  /** Sends one protocol call and returns the reply's result as JSON text. */
  send(method: string, params: CdpParams = {}): Promise<string> {
    const id = this.nextId;

    this.nextId += 1;

    if (method === "Page.navigate") this.record(`Page.navigate ${params.url ?? ""}`);

    const reply = new Promise<string>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });

    const slow = setTimeout(() => {
      const call = `${method} ${params.expression?.slice(0, 200) ?? params.url ?? ""}`;

      void this.report().then((report) => console.error(`[browser] no reply for ${SLOW_CALL_MS / 1000} s to ${call}\n  ${report}`));
    }, SLOW_CALL_MS);

    return reply.finally(() => clearTimeout(slow));
  }

  /** Evaluates an expression in the page, waits for its promise, and returns the value as JSON text ("null" when it has none). */
  async evaluate(expression: string): Promise<string> {
    const wrapped = `(async () => JSON.stringify(await (${expression})) ?? "null")()`;
    const reply: EvaluateReply = JSON.parse(await this.send("Runtime.evaluate", { expression: wrapped, awaitPromise: true, returnByValue: true }));

    if (reply.exceptionDetails !== undefined) throw new Error(`the page threw: ${JSON.stringify(reply.exceptionDetails)}`);

    return reply.result?.value ?? "null";
  }

  /** A real mouse click, as the browser's input pipeline gets it (x and y are viewport CSS pixels): move, press, release. */
  async click(x: number, y: number): Promise<void> {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }

  /** The value of an expression, read as the type the caller names (the page and the harness are the same code base). */
  async json<T>(expression: string): Promise<T> {
    return JSON.parse(await this.evaluate(expression));
  }

  /** Waits for the page script to publish scxReady (the page loads after the DevTools connection opens): "ok" or the failure message. */
  async ready(limitMs = 60_000): Promise<string> {
    const expired = Promise.withResolvers<never>();

    // A reply can stay out for ever (a page that never gets ready, a call lost in a navigation), so the limit ends the wait itself.
    const timer = setTimeout(() => {
      void this.report().then((report) => expired.reject(new Error(`the page did not publish scxReady within ${limitMs} ms\n  ${report}`)));
    }, limitMs);

    try {
      for (;;) {
        try {
          return await Promise.race([this.json<string>(WAIT_FOR_READY), expired.promise]);
        } catch (error) {
          // The first navigation destroys the execution context the call started in; ask again in the new one.
          if (!String(error).includes("Execution context was destroyed")) throw error;
        }
      }
    } finally {
      clearTimeout(timer);
    }
  }

  close(): void {
    this.socket.close();
  }
}

const WAIT_FOR_READY = "new Promise((resolve) => { const poll = () => (globalThis.scxReady ? resolve(globalThis.scxReady) : setTimeout(poll, 25)); poll(); })";

export type Launched = {
  readonly browser: BrowserCandidate;
  readonly port: number;
  readonly version: Record<string, string>;
  readonly profile: string;
  readonly process: ReturnType<typeof Bun.spawn>;
};

/** The port the browser chose: it writes it into its profile once it listens, so it can only be this launch's browser. */
async function waitForPort(profile: string, child: ReturnType<typeof Bun.spawn>, timeoutMs: number): Promise<number> {
  const file = join(profile, "DevToolsActivePort");
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`the browser ended with exit code ${child.exitCode} before it opened a DevTools port`);

    if (existsSync(file)) {
      const port = Number(readFileSync(file, "utf8").split("\n")[0]);

      if (port > 0) return port;
    }

    await Bun.sleep(100);
  }

  throw new Error(`the browser wrote no DevTools port into ${profile} within ${timeoutMs} ms`);
}

/** Starts the browser headed (a window on screen: WebGPU on a visible window, in the foreground, so the timers are not throttled). */
export async function launch(browser: BrowserCandidate, extraArgs: readonly string[] = []): Promise<Launched> {
  const profile = mkdtempSync(join(tmpdir(), "scx-browser-"));

  const args = [
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--enable-unsafe-webgpu",
    "--no-default-browser-check",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--window-position=0,0",
    "--window-size=1700,1150",
    ...(Bun.env["SCX_WASM_HEADLESS"] === "1" ? ["--headless=new"] : []),
    ...(Bun.env["SCX_BROWSER_ARGS"]?.split(" ").filter((arg) => arg !== "") ?? []),
    ...extraArgs,
    "about:blank",
  ];

  const child = Bun.spawn([browser.path, ...args], { stdout: "ignore", stderr: "ignore" });
  const port = await waitForPort(profile, child, 30_000);
  const response = await fetch(`http://127.0.0.1:${port}/json/version`);
  const version: Record<string, string> = JSON.parse(await response.text());

  const launched: Launched = { browser, port, version, profile, process: child };
  const expired = Promise.withResolvers<never>();
  const timer = setTimeout(() => expired.reject(new Error(`the browser did not turn its extensions off within ${EXTENSIONS_LIMIT_MS} ms`)), EXTENSIONS_LIMIT_MS);

  // None of the calls below ends by itself when the browser or its extensions page stops answering.
  try {
    await Promise.race([disableExtensions(launched), expired.promise]);
  } catch (error) {
    await stop(launched);
    throw error;
  } finally {
    clearTimeout(timer);
  }

  return launched;
}

const EXTENSIONS_LIMIT_MS = 30_000;

const DISABLE_EXTENSIONS = `(async () => {
  while (!globalThis.chrome?.management) await new Promise((resolve) => setTimeout(resolve, 25));
  const on = (await chrome.management.getAll()).filter((each) => each.type === "extension" && each.enabled && each.mayDisable);
  for (const each of on) await chrome.management.setEnabled(each.id, false);
  return on.map((each) => each.name);
})()`;

/**
 * Helium ships uBlock Origin as a component extension, which no command-line switch turns off. While it starts in a fresh
 * profile it holds the network and cancels requests, so a tab opened in the first two seconds can lose its page script
 * (net::ERR_ABORTED) and never get ready. The extensions page is where the browser lets an extension be turned off.
 */
async function disableExtensions(launched: Launched): Promise<void> {
  const response = await fetch(`http://127.0.0.1:${launched.port}/json/new?about:blank`, { method: "PUT" });
  const target: { id: string; webSocketDebuggerUrl: string } = JSON.parse(await response.text());
  const page = await Cdp.connect(target.webSocketDebuggerUrl);

  try {
    await page.send("Page.enable");
    await page.send("Page.navigate", { url: "chrome://extensions" });
    await page.evaluate(DISABLE_EXTENSIONS);
  } finally {
    page.close();
    await fetch(`http://127.0.0.1:${launched.port}/json/close/${target.id}`);
  }
}

/** Every browser on this machine that a harness started, with its debugging port: a leftover one shows here. */
async function harnessBrowsers(): Promise<string> {
  const command =
    process.platform === "win32"
      ? ["powershell", "-NoProfile", "-Command", "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*scx-browser-*' -and $_.CommandLine -notlike '*--type=*' } | ForEach-Object { \"$($_.ProcessId) $($_.CommandLine)\" }"]
      : ["ps", "-eo", "pid,command"];

  const child = Bun.spawn(command, { stdout: "pipe", stderr: "ignore" });
  const lines = (await child.stdout.text()).split(/\r?\n/u).filter((line) => line.includes("scx-browser-") && !line.includes("--type="));

  return lines.map((line) => `${/^\s*\d+/u.exec(line)?.[0].trim() ?? "?"} ${/scx-browser-\w+/u.exec(line)?.[0] ?? ""}`).join(", ") || "none";
}

async function describe(launched: Launched): Promise<string> {
  const ended = launched.process.exitCode;
  const state = `browser ${launched.process.pid} on port ${launched.port}: ${ended === null ? "running" : `ended with ${ended}`}`;

  return `${state}; harness browsers on this machine: ${await harnessBrowsers()}`;
}

/** A new empty tab, with the page and runtime domains on and brought to the front, so the caller can set up the tab before it loads a URL. */
export async function openBlank(launched: Launched): Promise<Cdp> {
  const response = await fetch(`http://127.0.0.1:${launched.port}/json/new?about:blank`, { method: "PUT" });
  const target: { webSocketDebuggerUrl: string } = JSON.parse(await response.text());
  const page = await Cdp.connect(target.webSocketDebuggerUrl);

  page.describeBrowser = () => describe(launched);
  await page.send("Page.enable");
  await page.send("Runtime.enable");
  await page.send("Network.enable");
  await page.send("Page.bringToFront");

  return page;
}

export async function openPage(launched: Launched, url: string): Promise<Cdp> {
  const page = await openBlank(launched);

  await page.send("Page.navigate", { url });

  return page;
}

/** What the browser says about the GPU it picked, from the DevTools SystemInfo domain. */
export async function gpuReport(launched: Launched): Promise<string> {
  const browser = await Cdp.connect(launched.version["webSocketDebuggerUrl"] ?? "");

  try {
    return await browser.send("SystemInfo.getInfo");
  } finally {
    browser.close();
  }
}

export async function stop(launched: Launched): Promise<void> {
  // On Windows, killing the browser's main process can leave its GPU, renderer and utility helpers
  // running; they pile up across runs until D3D12 fails to make a device, and they hold the profile
  // open. taskkill /T ends the whole tree.
  if (process.platform === "win32") {
    await Bun.spawn(["taskkill", "/PID", String(launched.process.pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" }).exited;
  }

  launched.process.kill();
  await launched.process.exited;
  await Bun.sleep(300);
  // A helper can still hold files in the profile for a moment (EBUSY), so the delete retries for up
  // to 10 s before it fails.
  rmSync(launched.profile, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 });
}
