# Old bundle

`hello-c6b33e3.js.br` is `examples/hello/app.tsx` and the Solid runtime script as they were built at commit `c6b33e3`, the last commit before the Phase 3 schema additions. `tools/e2e/text-input.test.ts` runs it on the current engine (`[old-bundle-still-runs]`). Do not rebuild it from newer sources.

It was made in a checkout of `c6b33e3`:

```
bun packages/solid/bundle.ts --runtime scx-solid-runtime.js
bun packages/solid/bundle.ts --app examples/hello/app.tsx hello-app.js
```

The two scripts were joined in that order with a newline and compressed with brotli (quality 11). The runtime part sets `globalThis.__scx_solid` again, so the app runs on its own runtime and not on the one the host loads first.
