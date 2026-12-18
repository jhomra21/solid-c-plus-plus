import { renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";

const RETRYABLE = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_ATTEMPTS = 400;
const RENAME_WAIT_MS = 5;
const MS_PER_SECOND = 1000;

function sleep(milliseconds: number): Promise<void> {
  return new Promise((done) => setTimeout(done, milliseconds));
}

/**
 * Writes the bundle by temp file and rename, so the host never reads half a file, and gives every bundle a modification time later
 * than the one before: the host tells a new bundle from the old by size and time, and two saves of the same length within one
 * clock tick would look alike.
 */
export class BundleSink {
  readonly path: string;
  private readonly temp: string;
  private lastMtimeMs = 0;

  constructor(path: string) {
    this.path = path;
    this.temp = `${path}.tmp`;
  }

  /** Windows refuses a rename over a file the host has open for a moment; the host reads it in microseconds, so try again. */
  private async replace(): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        renameSync(this.temp, this.path);

        return;
      } catch (error) {
        const code = error instanceof Error && "code" in error ? String(error.code) : "";

        if (!RETRYABLE.has(code) || attempt >= RENAME_ATTEMPTS) throw error;
        await sleep(RENAME_WAIT_MS);
      }
    }
  }

  async write(bytes: Uint8Array): Promise<void> {
    writeFileSync(this.temp, bytes);
    const mtimeMs = Math.max(Date.now(), this.lastMtimeMs + 1);

    utimesSync(this.temp, mtimeMs / MS_PER_SECOND, mtimeMs / MS_PER_SECOND);
    await this.replace();
    this.lastMtimeMs = mtimeMs;
  }

  /** Removes the bundle and a temp file left by a failed write. */
  remove(): void {
    rmSync(this.temp, { force: true });
    rmSync(this.path, { force: true });
  }
}
