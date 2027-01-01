# @scx/solid

Solid 2 driving the scx engine tree: `createRenderer` from `@solidjs/universal`, wired to an op writer that writes into the engine's op buffers through the five-function host (`__scx_host`).

## Versions

| Package | Version | Source |
| --- | --- | --- |
| `solid-js` | 2.0.5 | npm, `latest` on 2026-12-12; depends on `@solidjs/signals ^2.0.5` |
| `@solidjs/universal` | 2.0.5 | npm `latest`, github.com/solidjs/solid (`packages/universal`); peer `solid-js ^2.0.5` |
| `babel-preset-solid` | 2.0.0-rc.2 | npm dist-tag `next`. **The Solid 2 compiler preset has no stable release**: `latest` is 1.9.x and compiles for Solid 1. Pinned exactly. |
| `@babel/core` | 7.29.19 | npm |
| `@babel/preset-typescript` | 7.29.17 | npm `latest-7` (the 8.x line is a different major) |

All pins are exact in `package.json` and `bun.lock`.

## How it fits together

- `bundle.ts`: Bun builds one script per app (iife, no module loader at run time). A Bun plugin runs Babel on `.tsx` files with `babel-preset-solid` (`generate: "universal"`, `moduleName: "@scx/solid"`) and `@babel/preset-typescript`, because Bun's own transpiler cannot do Solid's universal JSX. Usage: `bun packages/solid/bundle.ts app.tsx out.js`.
- `src/renderer.ts`: `createRenderer` with the engine's node operations. A batch of writes is committed once, from a microtask, so everything one Solid flush writes lands in one batch; the host drains microtasks after the flush and applies it.
- `src/op-writer.ts`: the TS twin of `engine/tree/src/op_writer.cc`, typed by `schema/generated/schema.ts`. Its header lists how it can disagree with the C++ decoder.
- `src/shadow-tree.ts`: parent, child and sibling links in JS, so Solid's questions never cross the bridge. Solid's empty-text sentinels live here as markers and are never sent to the engine.
- `src/props.ts`: props map to schema props; kind and range are checked from the generated schema.
- `src/style.ts`: **generated** (`bun run schema`) from `schema/props.json` and `schema/shorthands.json`: `Style` is the schema props plus the shorthands (`size`, `wFull`, `center`, `absolute`, `font`, ...), each with its range in the doc comment. A schema or table change regenerates it, and `schema:check` fails when it is stale.
- `src/shorthand.ts`: expands a style where it is written (D-61 Q4), the TS twin of the C++ builder's generated methods: keys apply in the order they are written, the last write of a prop wins, a write removes the earlier props of its group, a flag that is false or an undefined value sets nothing, and a wrong argument throws a `TypeError` naming the shorthand. `renderer.ts` diffs the expanded props, so a shorthand that goes away unsets what only it set. The decoder sees props only.
- `src/utf8.ts`: a UTF-8 encoder, because bare V8 has no `TextEncoder`.

- `src/service.ts`: `service<T>(name, methods)`, the client of a C++ service (`engine/services`, D-74). A call gives a promise with `cancel()`; it fails with a `ServiceError`, whose `code` is the service's own or one of the engine's: `unsupported` (a browser), `unavailable`, `unknown_service`, `unknown_method`, `busy` (an earlier call is over its time and still holds the service thread), `too_many_calls` (1,024 wait), `arguments_too_large` and `answer_too_large` (1 MiB), `answers_full` (16 MiB wait), `bad_arguments`, `bad_answer`, `timeout`, `cancelled`, `closing`, `broken` (the engine refused a batch), `internal` (the method threw) and `no_fixture` (a headless run). A cancelled call fails with `cancelled`, and nobody catching it is an error like any other failure. In a memo that is taken care of: Solid ignores the promise of a run that was replaced or disposed, so cancel there, and the service thread is free for the next call:

  ```tsx
  const found = createMemo(() => {
    const call = files.search(text());

    onCleanup(() => call.cancel());

    return call;
  });
  ```

  Outside a memo, catch it yourself.
- `src/events.ts`: the table of `onPress` handlers by node id and the one `dispatch` function the host calls per frame with the event buffer; a record for a dead node is dropped. `src/hit-test.ts`: `hitTest(x, y)`. Reads (`measure`, `hitTest`) commit pending writes first.
- `props.ts` checks kind and range from the generated schema and throws at the app's call site (D-61 Q5).

Tests: `tools/e2e/events.test.ts`, `tools/e2e/solid-writer.test.ts`, `cards-solid.test.ts`, `hello-solid.test.ts`, `shorthands.test.ts`, `primitives.test.ts`.
