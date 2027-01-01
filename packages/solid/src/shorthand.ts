import { SHORTHANDS } from "../../../schema/generated/shorthands.ts";

import type { ShorthandInfo, ShorthandSource } from "../../../schema/generated/shorthands.ts";
import { bitsOf, propInfo } from "./props.ts";
import type { PropValue, SetValue, Written } from "./props.ts";
import type { Style, TypeStyle } from "./style.ts";

/**
 * Where a style is expanded (D-61 Q4): shorthands become schema props here, as the C++ builder
 * expands them where the chain is written, and the engine's decoder sees only props. The table is
 * schema/shorthands.json (generated into schema/generated/shorthands.ts), the same file that
 * generates the C++ builder's methods, so the two cannot drift.
 *
 * The rules, the same as Element::effective_style in the C++ builder: keys are applied in the
 * order they are written, and the last write of a prop wins; a write also removes the earlier
 * props of its group (width and widthPercent). A key whose value is undefined is not there.
 */

const BY_KEY: ReadonlyMap<string, ShorthandInfo> = new Map(SHORTHANDS.map((info) => [info.key, info]));

/** What a style key can hold: a prop value, a text style, or an array of arguments. */
type Argument = PropValue | TypeStyle | readonly Argument[];

function isPropValue(argument: Argument): argument is PropValue {
  return Object(argument) !== argument;
}

function isTextStyle(argument: Argument): argument is TypeStyle {
  return Object(argument) === argument && !Array.isArray(argument);
}

function flagArguments(info: ShorthandInfo, value: Argument): readonly Argument[] {
  if (value !== true && value !== false) throw new TypeError(`${info.key} expects true or false, got ${String(value)}`);

  return [];
}

function tupleArguments(info: ShorthandInfo, value: Argument): readonly Argument[] {
  if (!Array.isArray(value)) throw new TypeError(`${info.key} expects an array of ${info.params.length} values`);
  const given: readonly Argument[] = value;
  const required = info.params.filter((param) => param.defaultValue === null).length;

  if (given.length < required || given.length > info.params.length) {
    throw new TypeError(`${info.key} expects ${required === info.params.length ? required : `${required} to ${info.params.length}`} values, got ${given.length}`);
  }

  return info.params.map((param, index) => (index < given.length ? given[index] : (param.defaultValue ?? undefined)));
}

function argumentsOf(info: ShorthandInfo, value: Argument): readonly Argument[] {
  if (info.arity === "flag") return flagArguments(info, value);

  return info.arity === "value" ? [value] : tupleArguments(info, value);
}

function fieldOf(info: ShorthandInfo, argument: Argument | undefined, field: string): number {
  if (argument === undefined || !isTextStyle(argument)) throw new TypeError(`${info.key} expects an object with ${field}`);
  const value = new Map(Object.entries<number>(argument)).get(field);

  if (value === undefined || Number(value) !== value) throw new TypeError(`${info.key}.${field} expects a number, got ${String(value)}`);

  return value;
}

function valueOf(info: ShorthandInfo, source: ShorthandSource, args: readonly Argument[]): SetValue {
  if ("value" in source) return source.value;
  const argument = args[source.param];

  if (source.field !== null) return fieldOf(info, argument, source.field);

  if (argument === undefined || !isPropValue(argument)) throw new TypeError(`${info.key} expects a single value for each argument`);

  return argument;
}

/** The props a shorthand sets for one value, each checked now so the error names the shorthand. A flag that is false sets nothing. */
function expandOne(info: ShorthandInfo, value: Argument): readonly (readonly [string, SetValue])[] {
  const args = argumentsOf(info, value);

  if (info.arity === "flag" && value === false) return [];
  const sets: (readonly [string, SetValue])[] = [];

  for (const [prop, source] of info.sets) {
    const resolved = valueOf(info, source, args);

    try {
      bitsOf(propInfo(prop), resolved);
    } catch (failure) {
      throw new TypeError(`${info.key}: ${failure instanceof Error ? failure.message : String(failure)}`, { cause: failure });
    }

    sets.push([prop, resolved]);
  }

  return sets;
}

function put(written: SetValue[], name: string, value: SetValue): void {
  const info = propInfo(name);

  if (info.element === true) throw new TypeError(`${name} is a prop of the element, not of style`);

  for (let at = 0; at < written.length; at += 2) {
    const other = String(written[at]);

    if (other === name || (info.group !== null && propInfo(other).group === info.group)) {
      written.splice(at, 2);
      // There is only one: the second of a group already removed the first.
      break;
    }
  }

  written.push(name, value);
}

/** The props a style writes, in write order: shorthands expanded, repeats and group members resolved. */
export function expandStyle(style: Style): Written {
  const written: SetValue[] = [];
  const values = Object.values<Argument>(style);

  // Not Object.entries: it makes an array for every key, and that was most of the time of a style change.
  for (const [at, key] of Object.keys(style).entries()) {
    const value = values[at];

    if (value === undefined) continue;
    const info = BY_KEY.get(key);

    if (info === undefined) {
      if (!isPropValue(value)) throw new TypeError(`"${key}" is not an scx prop or shorthand`);
      put(written, key, value);
    } else {
      for (const [prop, set] of expandOne(info, value)) put(written, prop, set);
    }
  }

  // A pushed array has room to grow, and a node keeps the record for life: the copy is just as long as it must be.
  return written.slice();
}
