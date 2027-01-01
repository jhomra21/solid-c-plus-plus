# Scx-launch

A keyboard launcher on scx ([plan](../../plans/launcher.md), [step L1 design](../../plans/launcher-l1-design.md)).

## L1a: how it can fail

Written before the code (D-18). Rows 24 to 32 are the design's (section 7); rows 33 on are what else can fail. The name in
brackets is the title of the rule or test that proves the row.

| # | How it can fail | Check |
| --- | --- | --- |
| 24 | The order of results depends on the order of the list. | tear `rank-is-stable`: the list is shuffled. |
| 25 | Adding a letter brings in an app that did not match before it. | tear `longer-matches-fewer`. Level 6 starts at 3 letters, so the rule holds for levels 1 to 5 at any length and for all levels from 3 letters on. |
| 26 | One wrong choice changes what a text finds for good. | `[learned-needs-two]` |
| 27 | Maths with a wrong order of operations, or wrong digits. | tear `math-equals-reference`: generated expressions, printed with as few parentheses as their order needs, against exact fractions. |
| 28 | A unit goes one way and does not come back. | tear `units-roundtrip`, and `[unit-values]`, a table of published values. |
| 29 | A wrong hour on the days the clocks change. | tear `zones-equal-reference`: every zone, times in the next 10 years, against Bun's `Intl`; where the two databases differ, against the source file. |
| 30 | An app name is taken for a question (`1Password`, `7-Zip`). | `[answer-not-app]` |
| 31 | A very long or deeply nested text stalls the frame. | `[answer-limits]`: 1,000 characters and 64 levels at most. |
| 32 | An accented or Cyrillic name is not found natively, although it is in the browser. | `[fold-in-v8]`: the same table of names in Bun and in our V8. |
| 33 | `core/` uses a string function our V8 does not have (`normalize`, `toLowerCase`, `localeCompare`, `\p{...}`), so it works in Bun only. | `[no-missing-functions]` reads the sources; `[fold-in-v8]` and `[answers-in-v8]` run them. |
| 34 | A name stored decomposed (a macOS file name) is not found by the composed text, or the reverse. | `[fold-decomposed]` |
| 35 | The generated tables no longer come from the pinned files. | `bun run launch:check`; a file whose hash differs is refused. |
| 36 | A damaged usage state throws, or loads numbers and shapes that break ranking later. | `[usage-damaged]`: an error value. |
| 37 | The learned state grows without limit, or a full one never learns a new pair. | `[usage-caps]` |
| 38 | The clock moves back and scores grow. | `[usage-clock-back]` |
| 39 | A huge power (`9^9^9`) runs for seconds or runs out of memory. | `[answer-limits]` |
| 40 | Division by zero or overflow shows `Infinity` or `NaN`. | `[math-no-answer]` |
| 41 | The copied value has separators, or differs from the shown one. | `[answer-copy]` |
| 42 | `in` is read as the separator when it means inch, or `Mb` and `MB` are taken for the same unit. | `[unit-names]` |
| 43 | A local time that does not exist, or happens twice, on a change day gives a wrong hour. | `[zone-gap-and-overlap]` |
| 44 | The zone table differs from its source at some change. | The generator checks every change of the next 10 years and writes nothing if one differs. |
| 45 | The answer names the wrong day across the date line. | `[zone-day]` |
| 46 | An abbreviation or city with two meanings gives an unexpected place. | `[zone-names]`: one documented meaning, and the answer shows the city. |
