import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join } from "node:path";

/**
 * Watches files by looking at them, not by asking the operating system to tell: a poll sees an editor that saves by rename, by
 * delete and create, or by write, and the same code runs on Windows and macOS. A file is "changed" when its content is, not
 * when its time is (Rune's watcher compares snapshots the same way), so a touch or a save of the same bytes does nothing.
 */

const POLL_MS = 40;
const SETTLE_MS = 25;
const RESCAN_EVERY = 10;
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".json"]);
const MAX_LISTED = 5000;
const MISSING = "missing";

interface Fingerprint {
  /** Size and modification time: only when they differ is the file read. */
  stamp: string;
  hash: string;
}

function stampOf(path: string): string {
  try {
    const stat = statSync(path);

    return `${stat.size}:${stat.mtimeMs}`;
  } catch {
    return MISSING;
  }
}

function hashOf(path: string): string {
  try {
    return String(Bun.hash(readFileSync(path)));
  } catch {
    return MISSING;
  }
}

function fingerprint(path: string): Fingerprint {
  const stamp = stampOf(path);

  return { stamp, hash: stamp === MISSING ? MISSING : hashOf(path) };
}

/** The source files under a folder, for a file a failed build could not find yet. node_modules and dot folders are skipped. */
export function listSources(folder: string): string[] {
  const found: string[] = [];
  const pending = [folder];

  for (let next = pending.pop(); next !== undefined && found.length < MAX_LISTED; next = pending.pop()) {
    for (const entry of readdirSync(next, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const full = join(next, entry.name);

      if (entry.isDirectory()) pending.push(full);
      else if (SOURCE_EXTENSIONS.has(extname(entry.name))) found.push(full);
    }
  }

  return found;
}

export interface WatchOptions {
  /** The entry's folder is listed too, so a file that is created after a failed build is seen. */
  readonly folder: string;
  /** Called once per batch of saves, after they settle. Never called again before it returns. */
  readonly onChange: () => Promise<void>;
  /** Whether a file that appears in the folder should count as a change (the last build failed). */
  readonly newFileMatters: () => boolean;
}

export class Watcher {
  private readonly known = new Map<string, Fingerprint>();
  private readonly options: WatchOptions;
  private timer: ReturnType<typeof setInterval> | undefined;
  private busy = false;
  private ticks = 0;

  constructor(options: WatchOptions) {
    this.options = options;
  }

  /** The folder an entry sits in. */
  static folderOf(entry: string): string {
    return dirname(entry);
  }

  /** The files a build read. A path that is no longer listed stops being watched; a new one is taken as it is now. */
  setInputs(paths: readonly string[]): void {
    const keep = new Set([...paths, ...listSources(this.options.folder)]);

    for (const path of this.known.keys()) if (!keep.has(path)) this.known.delete(path);

    for (const path of keep) if (!this.known.has(path)) this.known.set(path, fingerprint(path));
  }

  /** Looks at every watched file; true when the content of one is not what it was. */
  private scan(): boolean {
    let changed = false;

    for (const [path, before] of this.known) {
      const stamp = stampOf(path);

      if (stamp === before.stamp) continue;
      const after = { stamp, hash: stamp === MISSING ? MISSING : hashOf(path) };

      this.known.set(path, after);

      if (after.hash !== before.hash) changed = true;
    }

    return changed;
  }

  /** True when a source file appeared in the folder since the last look. */
  private discover(): boolean {
    let appeared = false;

    for (const path of listSources(this.options.folder)) {
      if (this.known.has(path)) continue;
      this.known.set(path, fingerprint(path));
      appeared = true;
    }

    return appeared;
  }

  private async tick(): Promise<void> {
    this.ticks += 1;
    let changed = this.scan();

    if (this.ticks % RESCAN_EVERY === 0 && this.discover() && this.options.newFileMatters()) changed = true;

    if (!changed) return;

    // A save is often several writes; wait for them to end, then take them all as one.
    await new Promise((done) => setTimeout(done, SETTLE_MS));
    this.scan();
    await this.options.onChange();
  }

  start(): void {
    this.timer = setInterval(() => {
      if (this.busy) return;
      this.busy = true;
      void this.tick().finally(() => {
        this.busy = false;
      });
    }, POLL_MS);
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }
}
