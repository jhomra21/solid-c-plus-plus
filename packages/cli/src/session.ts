import { build, describeFailure } from "./build.ts";
import { Watcher } from "./watch.ts";

import type { BuiltScript } from "../../solid/bundle.ts";

/**
 * What `scx dev` and `scx dev --web` share: build the entry, watch what it was built from, and hand each new, different script
 * to `publish`. The first build must work (the caller refuses otherwise); a later one that fails prints its report once and
 * leaves what is running alone, and the next good save goes through.
 */
export class DevSession {
  private readonly entry: string;
  private readonly publish: (script: Uint8Array) => Promise<void>;
  private readonly watcher: Watcher;
  private last: Uint8Array | undefined;
  private failed = false;

  constructor(entry: string, publish: (script: Uint8Array) => Promise<void>) {
    this.entry = entry;
    this.publish = publish;
    this.watcher = new Watcher({
      folder: Watcher.folderOf(entry),
      onChange: () => this.rebuild(),
      newFileMatters: () => this.failed,
    });
  }

  /** The first build, published. Throws the build's failure. */
  async first(): Promise<void> {
    await this.accept(await build(this.entry));
  }

  private async accept(built: BuiltScript): Promise<void> {
    // The list of files is the one of the last build that worked: a failed build keeps it.
    this.watcher.setInputs(built.inputs);
    const bytes = new Uint8Array(await built.script.arrayBuffer());

    this.failed = false;

    // A save that changes no byte of the script (a comment, a rename the minifier erases) is not a reload.
    if (this.last !== undefined && Buffer.compare(this.last, bytes) === 0) return;
    this.last = bytes;
    await this.publish(bytes);
  }

  private async rebuild(): Promise<void> {
    try {
      await this.accept(await build(this.entry));
    } catch (error) {
      this.failed = true;
      console.error(`scx dev: the build failed, the app keeps running the last good one\n${describeFailure(error instanceof Error ? error : String(error))}`);
    }
  }

  start(): void {
    this.watcher.start();
  }

  stop(): void {
    this.watcher.stop();
  }
}
