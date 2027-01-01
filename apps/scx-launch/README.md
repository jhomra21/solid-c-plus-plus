# Scx-launch

A keyboard launcher on scx ([plan](../../plans/launcher.md), [step L1 design](../../plans/launcher-l1-design.md)).

## What is here (step L1a)

Plain TypeScript in `core/`, with no Solid and no engine. Our V8 has no `Intl`, `normalize` or non-ASCII case change, so
`core/` uses none of them.

| File | What it gives |
| --- | --- |
| `core/fold.ts` | `fold(text)`: lower case without accents. |
| `core/match.ts` | `prepare(apps)` once, then `rank(index, typed, usage, now)`. |
| `core/usage.ts` | What openings teach: `recordOpen`, `learnedChoice`, `serializeUsage`, `parseUsage`. Damaged text is an error value. |
| `core/answers/answer.ts` | `answer(text, { instant, offset })`: maths, units or a time in another place, or null. |

Not here yet: the window, the list of installed apps, starting an app, and reading or writing the usage file.

## Checks

```sh
bun run launch:test          # the rules; needs a built engine for [fold-in-v8] and [answers-in-v8] (or set SCX_JS_RUN)
bun run launch:test:plants   # every planted bug must make its rule fail
bun run launch:check         # the generated tables still come from the pinned files
bun run launch:generate      # after changing a pin or a generator
```

## Generated tables and their sources

All are pinned by SHA-256 in `deps.lock.json` and read only by the generators and tests, not by a build.

| Table | From | Size |
| --- | --- | --- |
| `core/fold-data.ts` | `UnicodeData.txt` and `CaseFolding.txt`, Unicode 18.0.0 (Unicode License v3) | 33 KB, 2,698 entries |
| `core/answers/zone-data.ts` | PyPI `tzdata` 2026.6, IANA 2026f (package Apache-2.0, IANA data public domain), 2026 to 2037 | 19 KB |

The fold covers every script the Unicode data has case or canonical decompositions for, and removes combining diacritical
marks. A Latin letter with a stroke or hook becomes the letter its name starts with (`Ł` is `l`). It leaves out the CJK
compatibility ideographs, compatibility decompositions (ligatures, full-width forms) and reordering of the marks it keeps.

The zone table holds each zone's rule, plus a list of changes for the 15 names whose rule does not give them all:
Africa/Casablanca, Africa/El_Aaiun, America/Edmonton, America/Havana, America/Inuvik, America/Rainy_River,
America/Vancouver, America/Winnipeg, America/Yellowknife, Asia/Gaza, Asia/Hebron, Canada/Central, Canada/Mountain,
Canada/Pacific and Cuba. The years are constants in `tools/zones/gen-zones.ts`; raise them when the pin moves.

Bun 1.4.4's `Intl` on Windows matches IANA 2026a, so it differs from the table for 13 names: Africa/Casablanca,
Africa/El_Aaiun, America/Edmonton, America/Havana, America/Inuvik, America/Rainy_River, America/Vancouver,
America/Winnipeg, America/Yellowknife, Canada/Central, Canada/Mountain, Canada/Pacific and Cuba. The rule
`zones-equal-reference` accepts a difference only when the table equals the 2026f file and `Intl` equals the 2026a or 2025c
file, both pinned.

## What answers mean

- A zone abbreviation means that city's clock all year: `pst` in July is the time in Los Angeles then. `cst` is Chicago,
  `ist` India, `bst` London, `ast` Halifax, `gst` Dubai, `utc` and `gmt` are UTC.
- A local time that happens twice is the first one. A time the clocks skip uses the offset from before the change.
- Gallons, pints and the other measures are the U.S. ones; `uk gal` is imperial. `ton` is the short ton. A year is 365.25
  days, and there is no month.
- `MB` is megabytes and `Mb` megabits. All lower case (`mb`, `kb`) means bytes.
- `200+10%` is 220, and `-2^2` is -4. 12 significant digits are shown.

Unit factors are cited in `core/answers/units.ts`. The stone (14 lb) is the one factor without a standards-body source.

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
