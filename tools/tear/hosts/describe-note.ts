/**
 * Preloaded in the model folder (models/bunfig.toml). The process tear starts as `host` has 10 s to answer `describe`, and tear shows
 * what it wrote only when it fails, so these lines say how far it got ([describe-says-where]).
 */
export function describeNote(what: string): void {
  if (process.argv[2] === "host") process.stderr.write(`tear model host of ${process.argv[3] ?? "?"}: ${what} at ${new Date().toISOString()}, ${performance.now().toFixed(0)} ms after the process started\n`);
}

describeNote("importing");
