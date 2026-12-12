// A runtime script that leaves a host-owned global behind: a restored context would carry a stale copy.
globalThis.scxApp = { toggle() {} };
