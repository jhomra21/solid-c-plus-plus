import { service } from "@scx/solid";
import type { ServiceCall } from "@scx/solid";

/** The launcher's two C++ services (apps/scx-launch/services). README.md lists the codes they fail with. */

export type App = {
  /** Names the app to open(), and only as long as the app is in the newest list. */
  readonly id: string;
  readonly name: string;
  readonly alternates: readonly string[];
  /** Milliseconds since 1970, or 0 when the system does not say. */
  readonly installed: number;
};

type Apps = {
  list(): ServiceCall<readonly App[]>;
  /** Cancel a running list() first, or this waits for it. */
  open(id: string): ServiceCall<null>;
};

export type StorageName = "settings" | "usage" | "apps";

type Storage = {
  /** The JSON text that was written last, or null when there is none. Fails once with `broken` when the file is damaged. */
  read(name: StorageName): ServiceCall<string | null>;
  /** Takes JSON text only, at most 1 MiB. */
  write(name: StorageName, text: string): ServiceCall<null>;
};

export const apps = service<Apps>("apps", ["list", "open"]);

export const storage = service<Storage>("storage", ["read", "write"]);
