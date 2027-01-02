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

Not here yet: the window, and the rules for when the list is read and the files are written.

## The two services (step L1c)

C++ in `services/`, called from JS through `app/services.ts`. Both run on the app's one service thread. Headless runs take the answers
of `app/services.fixture.json` (`--services`).

| Method | What it does |
| --- | --- |
| `apps.list()` | The installed apps, without web links. An `id` is good for `open` as long as it is in the last complete list. |
| `apps.open(id)` | Opens that app as the Start menu or the Finder does. Makes the list itself when there is none yet. Cancel a running `list` first. |
| `storage.read(name)` | The text of `settings`, `usage` or `apps`, or null when there is none. |
| `storage.write(name, text)` | Replaces the text in one step. Whatever dies during it, the old text or the new one is there, whole. |

`installed` is in milliseconds since 1970, or 0 when it is not known. Windows gives no such date, so there it is when the program's file
or the package's folder was made.

| Code | From | Meaning |
| --- | --- | --- |
| `bad_arguments` | all | The wrong type or number of arguments. |
| `not_found` | `open` | The id is not in the last list, or the app is gone. |
| `refused` | `open` | The user said no to the permission prompt. |
| `open_failed` | `open` | The system could not start it, for example a damaged program. |
| `list_failed` | `list`, `open` | The system could not list the apps. The last complete list stays. |
| `unknown_name` | `storage` | Not one of the three names. |
| `too_large` | `storage` | The file is over 1 MiB. |
| `not_json` | `write` | The text is not JSON, not UTF-8 or nested too deep. The old text stays. |
| `broken` | `read` | The file was not JSON. It is now `<name>.broken`, and the next read gives null. If the rename failed it is still there. |
| `locked` | `storage` | Another program kept the file for a second (Windows). Nothing was changed. |
| `read_failed`, `write_failed` | `storage` | Another fault of the disk or its rights. The old text stays. |

The bridge adds its own (`engine/services/README.md`), among them `cancelled`, `timeout`, `busy`, and `arguments_too_large`, which a text
just under 1 MiB, or one with many quotes, meets first.

Limits: a list has at most 1,000 KiB, and what does not fit is left out. `list` may take 30 s, for a cold disk just after the computer
starts. `open` may take 60 s, since Windows may be asking the user for permission.

Nothing from JS reaches the system but an id of the last list: there is no way to pass an argument. A shortcut of the Start menu keeps the
arguments that are saved in it, and a shortcut to a document opens the document, because that is what the Start menu does. Installed web
apps and developer prompts need it.

After a crash of the app or of the system the old text or the new one is there, whole. After a power cut too, but then the last save may be
missing. Design 5.3 says how, with the sources.

The files are in `%LOCALAPPDATA%\Scx-launch` and `~/Library/Application Support/Scx-launch`, for the user's account only. No flag and no
environment variable moves them.

```sh
bun run test:e2e:launch           # every row of the design's table, in a window; opens programs of its own only
bun run test:e2e:launch:plants    # four planted bugs must each make their row fail
bun run test:asan:launch          # the same rows under the address sanitizer
bun run test:tsan:launch          # and under the thread sanitizer (macOS)
bun run test:e2e:launch:front     # experiment E5; see below
```

E5 counts how often an opened app comes to the front, 20 times for one that is not running and 20 times for one that is. It waits until
nobody has used the computer for 10 minutes and stops when input comes back. On Windows it clicks on its own windows to give them the
keyboard. While a window of an administrator's program is in front Windows may refuse that, and the round is counted as invalid.
`--now --rounds 1` is for CI. The counts are in `artifacts/e2e/launch-services/front.json`.

## Checks

```sh
bun run launch:test          # the rules; needs a built engine for [fold-in-v8] and [answers-in-v8] (or set SCX_JS_RUN)
bun run launch:test:plants   # every planted bug must make its rule fail
bun run launch:check         # the generated tables still come from the pinned files
bun run launch:generate      # after changing a pin or a generator
bun run launch:measure       # what answer() costs in our V8; needs a release scx-js-run (or set SCX_JS_RUN)
```

The nightly tear run also runs the five tear rules at 1,000 cases with the date as the seed, as its stage
`nightly-launch` (`bun tools/tear/run.ts nightly-launch`).

## Generated tables and their sources

All are pinned by SHA-256 in `deps.lock.json` and read only by the generators and tests, not by a build.
They are kept as downloaded in `build/launch-data/scx-downloads` (CI caches it); a failed download is tried four times.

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

## Limits of a question

A question is answered while its text is typed, so it must not cost a frame.

- 1,000 characters and 64 levels of nesting at most.
- A fraction is exact up to 1,024 bits above and below the line. Past that it goes on as a double.
- One question may have 16,384 bits reduced exactly. A typed sum uses a few hundred. Past that it goes on in doubles.
  The value limit alone is not enough: one reduction at 1,024 bits takes about 65 µs in our V8, and a question holds about
  500 operations.
- A value that a double cannot hold with 53 bits (above about 1.8e308, or below about 2.2e-308) is no answer once it has
  to be a double. That includes a value on the way to a smaller result, as in `7^1400/3^2500`.
- A unit is looked up only in a text no longer than the longest unit name.

The longest questions found for each path, from `bun run launch:measure` (`test/worst-questions.ts` has the texts). Mean
of repeated calls after the first, release `scx-js-run`, Windows on a Ryzen 9 9900X, one run each. "Before" is the
core before these limits. Not measured on the Mac.

| Question | Characters | Before ms | Now ms | Answered |
| --- | --- | --- | --- | --- |
| units of a long sum | 998 | 3.175 | 0.647 | yes |
| 500 ones added | 999 | 0.394 | 0.508 | yes |
| sum of 1/p | 999 | 3.741 | 0.458 | yes |
| sum of p/q, big primes | 999 | 3.030 | 0.345 | yes |
| round of big quotients | 991 | 0.576 | 0.318 | yes |
| decimals times decimals | 999 | 4.927 | 0.310 | yes |
| sum within the allowance, then ones | 1000 | 31.286 | 0.278 | yes |
| sqrt of big numbers | 997 | 0.328 | 0.271 | yes |
| sum of 7^360/3^640 | 997 | 5.342 | 0.265 | yes |
| product of big quotients | 981 | 4.786 | 0.260 | no, now yes |
| sum of coprime powers to 255 bits | 1000 | 4.698 | 0.246 | yes |
| sum of 7^90/3^160 | 991 | 1.070 | 0.244 | yes |
| sum of coprime powers | 995 | 52.000 | 0.183 | yes |
| 480 closing parentheses and a unit | 999 | 9.182 | 0.179 | no |
| sqrt of 1023 bits | 997 | 0.045 | 0.164 | no, now yes |
| percent of percent | 997 | 0.140 | 0.158 | no |
| repeated in | 1000 | 4.614 | 0.133 | no |
| power tower | 999 | 0.100 | 0.109 | no |
| time in, and in again | 999 | 4.614 | 0.103 | no |
| units all the way | 999 | 7.630 | 0.101 | no |
| 990 minus signs | 1000 | 0.082 | 0.083 | no |
| words before a unit question | 1000 | 7.885 | 0.077 | no |
| 980 digits and a unit | 1000 | 9.227 | 0.076 | yes, now no |
| round of 1023 bits | 993 | 0.246 | 0.073 | yes, now no |
| 500 e multiplied | 999 | 0.070 | 0.069 | yes |
| powers of 2 added | 995 | 0.282 | 0.046 | yes, now no |
| sum of 7^1400/3^2500 | 995 | 144.000 | 0.040 | yes, now no |
| time in a long accented word | 1000 | 0.057 | 0.038 | no |
| time in a long word | 1000 | 0.057 | 0.038 | no |
| thousands separators | 999 | 0.021 | 0.036 | yes, now no |
| one number of 998 digits | 1000 | 0.019 | 0.033 | yes, now no |
| long fractions | 910 | 0.019 | 0.027 | yes |
| long word, a name | 1000 | 0.022 | 0.022 | no |
| unit question of accents | 1000 | 0.071 | 0.022 | no |
| time in spaces | 1000 | 0.026 | 0.021 | no |
| long target unit | 1000 | 0.036 | 0.019 | no |
| one decimal of 995 digits | 999 | 0.038 | 0.017 | yes |
| spaces inside a unit | 997 | 0.011 | 0.013 | yes |
| ordinary: 10 km to mi | 11 | 0.006 | 0.007 | yes |
| ordinary: 3pm pst in tokyo | 16 | 0.006 | 0.006 | yes |
| spaces inside a sum | 1000 | 0.003 | 0.004 | yes |
| ordinary: 1.005^360*200000 | 16 | 0.234 | 0.003 | yes |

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
| 31 | A very long or deeply nested text stalls the frame. | `[answer-limits]`: 1,000 characters and 64 levels at most. `[exact-limit]` and `[exact-work]`: how much is computed exactly. |
| 32 | An accented or Cyrillic name is not found natively, although it is in the browser. | `[fold-in-v8]`: the same table of names in Bun and in our V8. |
| 33 | `core/` uses a string function our V8 does not have (`normalize`, `toLowerCase`, `localeCompare`, `\p{...}`), so it works in Bun only. | `[no-missing-functions]` reads the sources; `[fold-in-v8]` and `[answers-in-v8]` run them. |
| 34 | A name stored decomposed (a macOS file name) is not found by the composed text, or the reverse. | `[fold-decomposed]` |
| 35 | The generated tables no longer come from the pinned files. | `bun run launch:check`; a file whose hash differs is refused. |
| 36 | A damaged usage state throws, or loads numbers and shapes that break ranking later. | `[usage-damaged]`: an error value. |
| 37 | The learned state grows without limit, or a full one never learns a new pair. | `[usage-caps]` |
| 38 | The clock moves back and scores grow. | `[usage-clock-back]` |
| 39 | A huge power (`9^9^9`) runs for seconds or runs out of memory. | `[answer-limits]`, `[exact-limit]` |
| 40 | Division by zero or overflow shows `Infinity` or `NaN`. | `[math-no-answer]` |
| 41 | The copied value has separators, or differs from the shown one. | `[answer-copy]` |
| 42 | `in` is read as the separator when it means inch, or `Mb` and `MB` are taken for the same unit. | `[unit-names]` |
| 43 | A local time that does not exist, or happens twice, on a change day gives a wrong hour. | `[zone-gap-and-overlap]` |
| 44 | The zone table differs from its source at some change. | The generator checks every change of the next 10 years and writes nothing if one differs. |
| 45 | The answer names the wrong day across the date line. | `[zone-day]` |
| 46 | An abbreviation or city with two meanings gives an unexpected place. | `[zone-names]`: one documented meaning, and the answer shows the city. |
| 47 | A data host answers with an error once, or drops the connection, and the CI run fails. | `[download-retried]`: four tries, with a longer pause each time. |
| 48 | A wrong file is accepted, or asked for again until it passes. | `[download-wrong-hash]`: one request, then a failure; also the `pin-refused` plant. |
