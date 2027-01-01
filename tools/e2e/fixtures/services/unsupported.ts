import { service } from "@scx/solid";
import type { ServiceCall } from "@scx/solid";

/** [service-unsupported] evaluated in a page of the browser build: the code that a call of a C++ service fails with. */

const apps = service<{ list(): ServiceCall<readonly string[]> }>("apps", ["list"]);

void apps.list().catch((error) => Object.assign(globalThis, { scxTestCode: error.code }));
