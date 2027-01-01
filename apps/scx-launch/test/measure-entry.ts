/** Bundled by measure.ts and run by scx-js-run: the mean time of answer() on each question, after a first call. */
import { answer } from "../core/answers/answer.ts";
import { WORST_QUESTIONS } from "./worst-questions.ts";

const NOW = { instant: Date.UTC(2027, 6, 1, 12), offset: 120 };

/** Long enough that a clock of whole milliseconds gives two digits. */
const BUDGET_MS = 200;

type Row = { readonly name: string; readonly length: number; readonly ms: number; readonly answered: boolean };

function measured(name: string, text: string): Row {
  answer(text, NOW);
  const started = Date.now();
  let calls = 0;
  let elapsed = 0;

  while (elapsed < BUDGET_MS) {
    answer(text, NOW);
    calls += 1;
    elapsed = Date.now() - started;
  }

  return { name, length: text.length, ms: elapsed / calls, answered: answer(text, NOW) !== null };
}

console.log(JSON.stringify(WORST_QUESTIONS.map(([name, text]) => measured(name, text))));
