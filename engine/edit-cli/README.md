# scx-edit-cli

One `edit::EditState` on a command line, natively and under Bun (`build/wasm-release/bin/scx-edit-cli.js`). `tools/e2e/edit.test.ts` and `tools/tear/models/edit.tear.ts` drive it.

```
scx-edit-cli --drive
```

Each line of stdin is one operation in JSON, and each gives one line on stdout. An operation or a member it does not know, or a value of the wrong type, ends it with code 2 and a message. Offsets are bytes; flags are false and numbers 0 when left out.

| `op` | Members | Does |
| --- | --- | --- |
| `open` | `max_bytes`, `max_utf16`, `multiline`, `read_only`, `seq`, `quiet` | A new field. `quiet` leaves texts out of the answers |
| `limits` | `max_bytes`, `max_utf16`, `multiline`, `read_only` | `set_limits` |
| `view` | `columns`, `rtl` | The made-up layout of `columns.h`: a line has so many clusters (0 for no wrapping), and Left is forward with `rtl` |
| `insert` | `text`, `hex`, `times`, `from`, `pasted` | `insert`. `hex` is for bytes that JSON cannot carry; `times` repeats the text. With `from` (`text`, `selected`, `composition`) the input is the field's own view of that |
| `run` | `command`, `wild`, `upstream` | `run`. With `wild` the navigator answers every question with that offset |
| `ime` | `kind` (`preedit`, `commit`, `cancel`), `text`, `hex`, `times`, `start`, `end`, `clauses`, `before`, `after` | `ime`. A clause is `[start, end, target]` |
| `select` | `anchor`, `focus`, `upstream` | `set_selection` |
| `value` | `text`, `hex`, `times`, `from`, `seq` | `set_value` |
| `focus` | `on` | `set_focused` |
| `finish`, `cancel` | | `finish_composition`, `cancel_composition` |
| `binding` | `key`, `mods`, `platform` (`mac`, `windows`), `multiline` | `command_for`. The answer is `{"command": name or null}` |
| `keys` | `text`, `times` | Types the text so often, one call each. The answer has the median time of a call, that of reading the whole text once, and the calls of `operator new` |
| `memory` | | The answer is `{"preedit": capacity}`: the bytes that the string of the preedit holds |

The other answers are the state: `text`, `selected`, `composition`, `bytes`, `utf16`, `anchor`, `focus`, `upstream`, `seq`, `steps` and `history` (undo steps and their bytes), and `changed` (text, selection, composition).
