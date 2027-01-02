import { PROPS } from "../../schema/generated/schema.ts";

/**
 * The Phase 3 props the engine accepts and does not act on yet, each with a value that is not its default, and the element types that
 * still ignore it when others do not. The milestone that gives a prop its effect removes it from this list.
 * [ignored-props-paint-nothing] writes every entry on every element type the schema puts it on.
 */
export const IGNORED_PROPS: readonly (readonly [name: string, value: string | number, on?: string])[] = [
  ["textAlign", "right", "text_input"],
  ["direction", "rtl", "text_input"],
  ["fontFamily", "Missing Serif"],
  ["selectable", 1],
  ["selectionScope", 1],
  ["selectionColor", "#ff0000ff"],
  ["focusable", 1],
  ["value", "typed"],
  ["valueSeq", 3],
  ["placeholder", "hint"],
  ["placeholderColor", "#ff0000ff"],
  ["multiline", 1],
  ["maxLength", 5],
  ["readOnly", 1],
  ["caretColor", "#ff0000ff"],
  ["autoFocus", 1],
];

/** The entries an element type takes and ignores. */
export const ignoredOn = (type: string): (readonly [name: string, value: string | number])[] =>
  IGNORED_PROPS.flatMap(([name, value, on]) => {
    const takes = on === undefined ? PROPS.find((info) => info.name === name)?.on?.includes(type) !== false : on === type;

    return takes ? [[name, value] as const] : [];
  });
