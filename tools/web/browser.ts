import { existsSync, mkdtempSync, rmSync } from "node:fs";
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
 *  2. the browser starts but the debugging port never answers (another instance holds the profile, or a firewall): times out and says so.
 *  3. an evaluation throws in the page: the exception text and line are in the error.
 *  4. the page navigates away or the browser dies mid-run: the pending call rejects when the socket closes.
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

type CdpMessage = { readonly id?: number; readonly result?: object; readonly error?: { readonly message: string } };

type EvaluateReply = { readonly result?: { readonly value?: string }; readonly exceptionDetails?: object };

export class Cdp {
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

    if (message.id === undefined) return;
    const entry = this.pending.get(message.id);

    this.pending.delete(message.id);

    if (message.error !== undefined) entry?.reject(new Error(message.error.message));
    else entry?.resolve(JSON.stringify(message.result ?? {}));
  }

  /** Sends one protocol call and returns the reply's result as JSON text. */
  send(method: string, params: CdpParams = {}): Promise<string> {
    const id = this.nextId;

    this.nextId += 1;

    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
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
    const timer = setTimeout(() => expired.reject(new Error(`the page did not publish scxReady within ${limitMs} ms`)), limitMs);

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

async function waitForPort(port: number, timeoutMs: number): Promise<Record<string, string>> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);

      if (response.ok) return JSON.parse(await response.text());
    } catch {
      await Bun.sleep(100);
    }
  }

  throw new Error(`the browser did not open its DevTools port ${port} within ${timeoutMs} ms`);
}

/** Starts the browser headed (a window on screen: WebGPU on a visible window, in the foreground, so the timers are not throttled). */
export async function launch(browser: BrowserCandidate, port: number, extraArgs: readonly string[] = []): Promise<Launched> {
  const profile = mkdtempSync(join(tmpdir(), "scx-browser-"));

  const args = [
    `--remote-debugging-port=${port}`,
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
  const version = await waitForPort(port, 30_000);

  return { browser, port, version, profile, process: child };
}

/** A new empty tab, with the page and runtime domains on and brought to the front, so the caller can set up the tab before it loads a URL. */
export async function openBlank(launched: Launched): Promise<Cdp> {
  const response = await fetch(`http://127.0.0.1:${launched.port}/json/new?about:blank`, { method: "PUT" });
  const target: { webSocketDebuggerUrl: string } = JSON.parse(await response.text());
  const page = await Cdp.connect(target.webSocketDebuggerUrl);

  await page.send("Page.enable");
  await page.send("Runtime.enable");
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
