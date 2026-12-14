# reconcile-lab

Test app for the M4 reconciler, event buffer and virtual clock. Every scene is one way a reconciler fails; the table is in [engine/tree/README.md](../../engine/tree/README.md) ("State, the reconciler and events") and the checks are in `tools/e2e/reconcile.test.ts`.

Scene `name` is step 1 of a case, `name@2` (and `@3` for `ids` and `refused`) is a later step. The "go" button (key `go`) moves the state to the next step, so a tap on it from `name` must leave the tree of a fresh `name@2`. Extra scenes: `ticker` (counts up every 1000 ms), `spin` (a timer that is always due, so `wait idle` fails) `covered` (a node under another, and one outside the window) and `invisible` (every 100 ms a prop that draws nothing changes: a windowed run applies a batch each time and draws no frame, D-57 Q2).

```
scx-reconcile-lab --scene retype --script steps.json --trace trace.jsonl --tree after.json
```
