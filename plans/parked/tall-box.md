# Parked: edges of very tall boxes

Parked by the owner on 2026-12-28 (D-68 on master). It comes back before the DAW needs long scrolled content.

- `17c96c1` on this branch is the complete fix. Every edge test and all nine CI jobs passed (run 52351063341). It slows paint of the 5,000-node scene by 11 to 12%.
- `tall-box-v4.patch` applies on top of `17c96c1` and is the faster rework. It is not finished: `paint_own` has a complexity of 11 (limit 10), clang-format reports lines, and clang-tidy, the tests and the pictures have not run on it. An earlier step of the rework passed `large-box.test.ts` (120 pass).

## What the rework costs

Windows, RTX 5070 Ti, release, pinned to one core, 12 rounds, `ms.paint` p50 of `scx-bench-static`:

| Build | static, ms | slower than master in | 64 touched, ms | slower than master in |
| --- | --- | --- | --- | --- |
| master | 0.4128 | | 0.4673 | |
| master rebuilt here (control) | 0.4138 | 9 of 12 | 0.4732 | 7 of 12 |
| v4 | 0.4282 | 11 of 12 | 0.4929 | 11 of 12 |
| v4 without the clip pointer (diagnosis only) | 0.4597 | 12 of 12 | 0.4830 | 10 of 12 |

Removing the clip pointer did not bring the time back, so the size of `Clip` is not the cause. The next suspect is the `goes_far` test that every drawn box runs. The idea not tried yet: decide once per frame whether any box can go far off the window.
