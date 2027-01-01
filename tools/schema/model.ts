import { readFileSync } from "node:fs";
import { join } from "node:path";

export type PropKind = "f32" | "u32" | "enum" | "color" | "str";

export type ArgType = "id" | "id_or_zero" | "element_type" | "prop" | "u32" | "f32" | "color" | "bits" | "str";

export type ElementTypeDef = { readonly name: string; readonly id: number; readonly doc: string };

export type PropDef = {
  readonly name: string;
  readonly id: number;
  readonly kind: PropKind;
  readonly enum?: string;
  readonly layout: boolean;
  readonly min?: number;
  readonly max?: number;
  readonly default?: number;
  readonly group?: string;
  /** The element types the prop may be written on; missing means any. */
  readonly on?: readonly string[];
  /** A prop of the element itself, never of `style`. */
  readonly element?: boolean;
  readonly doc?: string;
};

export type ArgDef = { readonly name: string; readonly type: ArgType };

export type OpDef = { readonly name: string; readonly opcode: number; readonly args: readonly ArgDef[]; readonly variable?: boolean };

export type CommandDef = { readonly name: string; readonly id: number; readonly argWords: number };

export type PropsFile = {
  readonly schema: number;
  readonly elementTypes: readonly ElementTypeDef[];
  readonly enums: Readonly<Record<string, readonly string[]>>;
  readonly props: readonly PropDef[];
};

export type OpsFile = {
  readonly schema: number;
  readonly magic: number;
  readonly protocolVersion: number;
  readonly headerWords: number;
  readonly limits: Readonly<Record<string, number>>;
  readonly ops: readonly OpDef[];
  readonly events: readonly string[];
  readonly commands: readonly CommandDef[];
};

export type Schema = { readonly props: PropsFile; readonly ops: OpsFile };

const PROP_KINDS: readonly string[] = ["f32", "u32", "enum", "color", "str"];
const ARG_TYPES: readonly string[] = ["id", "id_or_zero", "element_type", "prop", "u32", "f32", "color", "bits", "str"];
const NAME_PATTERN = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/u;
const MAX_ID = 255;

function fail(message: string): never {
  throw new Error("schema: " + message);
}

function checkUnique(what: string, values: readonly (string | number)[]): void {
  const seen = new Set<string | number>();

  for (const value of values) {
    if (seen.has(value)) fail("duplicate " + what + " " + String(value));
    seen.add(value);
  }
}

function checkNames(what: string, names: readonly string[]): void {
  for (const name of names) {
    if (!NAME_PATTERN.test(name)) fail(what + " name '" + name + "' is not snake_case");
  }

  checkUnique(what + " name", names);
}

function checkIds(what: string, ids: readonly number[]): void {
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 1 || id > MAX_ID) fail(what + " id " + String(id) + " is not in 1.." + String(MAX_ID));
  }

  checkUnique(what + " id", ids);
}

function checkProp(prop: PropDef, enums: Readonly<Record<string, readonly string[]>>): void {
  if (!PROP_KINDS.includes(prop.kind)) fail("prop " + prop.name + " has unknown kind " + prop.kind);

  if (prop.kind === "enum" && (prop.enum === undefined || enums[prop.enum] === undefined)) fail("prop " + prop.name + " names an unknown enum");

  if (prop.kind !== "enum" && prop.enum !== undefined) fail("prop " + prop.name + " is not an enum but names one");
}

function checkTargets(prop: PropDef, types: ReadonlySet<string>): void {
  if (prop.element !== undefined && prop.element !== true) fail("prop " + prop.name + ": element is true or missing");

  if (prop.on === undefined) return;

  if (prop.on.length === 0) fail("prop " + prop.name + " is on no element type");
  checkUnique("prop " + prop.name + " element type", prop.on);

  for (const name of prop.on) {
    if (!types.has(name)) fail("prop " + prop.name + " is on an unknown element type " + name);
  }
}

function checkProps(file: PropsFile): void {
  checkNames("element type", file.elementTypes.map((entry) => entry.name));
  checkIds("element type", file.elementTypes.map((entry) => entry.id));
  checkNames("enum", Object.keys(file.enums));
  checkNames("prop", file.props.map((entry) => entry.name));
  checkIds("prop", file.props.map((entry) => entry.id));

  const types = new Set(file.elementTypes.map((entry) => entry.name));

  for (const prop of file.props) {
    checkProp(prop, file.enums);
    checkTargets(prop, types);
  }

  for (const [name, values] of Object.entries(file.enums)) {
    checkNames("enum " + name + " value", values);
  }
}

function checkOp(op: OpDef): void {
  checkNames("op arg", op.args.map((arg) => arg.name));

  for (const arg of op.args) {
    if (!ARG_TYPES.includes(arg.type)) fail("op " + op.name + " arg " + arg.name + " has unknown type " + arg.type);
  }
}

function checkOps(file: OpsFile): void {
  checkNames("op", file.ops.map((entry) => entry.name));
  checkIds("opcode", file.ops.map((entry) => entry.opcode));
  checkNames("event", file.events);
  checkNames("command", file.commands.map((entry) => entry.name));
  checkIds("command", file.commands.map((entry) => entry.id));

  for (const op of file.ops) checkOp(op);

  if (file.events.length > 32) fail("more than 32 events do not fit the event mask word");
}

function readJson(path: string): PropsFile & OpsFile {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** Reads and checks schema/props.json and schema/ops.json under the given root directory. */
export function loadSchema(root: string): Schema {
  const props: PropsFile = readJson(join(root, "schema", "props.json"));
  const ops: OpsFile = readJson(join(root, "schema", "ops.json"));

  checkProps(props);
  checkOps(ops);

  return { props, ops };
}

/** "flex_direction" becomes "FlexDirection". */
export function pascal(name: string): string {
  return name
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

/** "flex_direction" becomes "flexDirection". */
export function camel(name: string): string {
  const text = pascal(name);

  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** The number of 32-bit words an argument takes. */
export function argWords(type: ArgType): number {
  return type === "str" ? 2 : 1;
}

/** The words of an op header plus all fixed arguments. Variable ops add a tail on top of this. */
export function fixedWords(op: OpDef): number {
  return 1 + op.args.reduce((total, arg) => total + argWords(arg.type), 0);
}
