# @scx/cli: `scx bundle` and `scx dev`

Phase 2 M6 (D-61). Run with `bun run scx -- <command>` from the repository root, or as the `scx` bin of this package.

```
scx bundle <entry> [-o out] [--standalone]
scx dev <entry> [--host PATH] [--dir DIR] [--port N] [-- host flags]
scx dev --web <entry> [--port N]
```

## `scx bundle`

Builds `<entry>` with the same path as `packages/solid/bundle.ts --app` (`Bun.build` plus babel-preset-solid; the CLI calls `buildApp`, it does not fork it) and writes the script to `out` (default `<entry>.js` next to the entry). The bytes equal those of `bundle.ts --app`. Exit 0 when written, 1 when the build fails (the build report is printed), 2 when the arguments are refused or the output cannot be written. One line on stderr for a refusal.

## `scx dev <entry>`

1. Builds the entry once. A first build that fails is a refusal (exit 2, "the first build failed"): there is nothing to keep running.
2. Starts the native host (`--host`, else `SCX_HOST`, else `build/$SCX_PRESET|win-debug|mac-debug/bin/scx-app`) as `scx-app --bundle <temp>/app.js --dev --dev-parent <cli pid> ...`. Flags after `--` go to the host. The CLI prints `scx dev: <bundle path>` and `scx dev: host pid N`.
3. Watches the build's inputs. **Where the inputs come from (the open point):** `Bun.build`'s metafile (`metafile.inputs`) of the last build, so an imported file is watched and a file the build never read is not. After a failed build the last good list is kept, and the entry's folder is rescanned too, so a file that is created to fix a missing import counts as an edit. "Changed" is decided by content hash (as Rune's snapshot compare does), not by time, so a save that changes nothing does not reload.
4. On a change it rebuilds. A good build whose script bytes differ is written to `app.js.tmp` and renamed over `app.js`, with an mtime strictly later than the previous one (the host compares size and mtime). A failed build prints one report ("the build failed, the app keeps running the last good one") and changes nothing; the next good save recovers.
5. When the CLI ends, the host ends: it checks its parent every 100 ms (`--dev-parent`), so a hard-killed CLI does not leave a window. When the host ends (window closed), the CLI ends.

## `scx dev --web <entry>`

Serves `build/web` (run `bun run web:build` first) with the `dev` app page `/dev.html`, built from the entry in memory, and `/__scx/generation`, a count of the saves. Every response has `Cache-Control: no-store`. The page polls the count every 100 ms and reloads itself when it changes. Prints `scx dev: http://127.0.0.1:PORT/dev.html`.
