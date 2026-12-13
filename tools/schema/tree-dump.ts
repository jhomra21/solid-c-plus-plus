import type { PropDef, Schema } from "./model.ts";

/**
 * The JSON Schema (draft 2020-12) of the tree dump `scx::tree::dump_json` writes (`--tree`), made from schema/props.json.
 * The shape is the one engine/tree/src/dump.cc writes: a node is either an element (id, type, key, rect, props, children) or a
 * text node (id, type "text_node", text); an element's props hold only the props that were set, under their schema names, and
 * never "key" (it has its own field). E2E validates real dumps against the checked-in file.
 */

type Described = { description?: string };

type NumberSchema = Described & { type: "number"; minimum?: number; maximum?: number };

type IntegerSchema = Described & { type: "integer"; minimum: number; maximum: number };

type EnumSchema = Described & { enum: readonly string[] };

type StringSchema = Described & { type: "string"; pattern?: string };

type PropSchema = NumberSchema | IntegerSchema | EnumSchema | StringSchema;

const U32_MAX = 4294967295;
const COLOR_PATTERN = "^#[0-9a-f]{8}$";

function described<Fragment extends Described>(fragment: Fragment, prop: PropDef): Fragment {
  if (prop.doc !== undefined) fragment.description = prop.doc;

  return fragment;
}

function numberSchema(prop: PropDef): NumberSchema {
  const fragment: NumberSchema = { type: "number" };

  if (prop.min !== undefined) fragment.minimum = prop.min;

  if (prop.max !== undefined) fragment.maximum = prop.max;

  return described(fragment, prop);
}

function integerSchema(prop: PropDef): IntegerSchema {
  return described<IntegerSchema>({ type: "integer", minimum: prop.min ?? 0, maximum: prop.max ?? U32_MAX }, prop);
}

function colorSchema(prop: PropDef): StringSchema {
  return described<StringSchema>({ type: "string", pattern: COLOR_PATTERN }, prop);
}

function propSchema(prop: PropDef, enums: Readonly<Record<string, readonly string[]>>): PropSchema {
  switch (prop.kind) {
    case "f32":
      return numberSchema(prop);
    case "u32":
      return integerSchema(prop);
    case "enum":
      return described<EnumSchema>({ enum: enums[prop.enum ?? ""] ?? [] }, prop);
    case "color":
      return colorSchema(prop);
    case "str":
      return described<StringSchema>({ type: "string" }, prop);
  }
}

const NODE_ID = { type: "integer", minimum: 1, maximum: U32_MAX, description: "A slot and a generation (D-34); the root is slot 1." };

const RECT = {
  type: "object",
  description: "The layout rect in logical points, relative to the parent.",
  properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" } },
  required: ["x", "y", "width", "height"],
  additionalProperties: false,
};

const TEXT_NODE = {
  type: "object",
  properties: { id: { $ref: "#/$defs/id" }, type: { const: "text_node" }, text: { type: "string" } },
  required: ["id", "type", "text"],
  additionalProperties: false,
};

function elementSchema(schema: Schema) {
  const props = schema.props.props.filter((prop) => prop.name !== "key");
  const properties = Object.fromEntries(props.map((prop) => [prop.name, propSchema(prop, schema.props.enums)]));

  return {
    type: "object",
    properties: {
      id: { $ref: "#/$defs/id" },
      type: { enum: schema.props.elementTypes.map((entry) => entry.name) },
      key: { type: ["string", "null"] },
      rect: { $ref: "#/$defs/rect" },
      props: { type: "object", properties, additionalProperties: false },
      children: { type: "array", items: { $ref: "#/$defs/node" } },
    },
    required: ["id", "type", "key", "rect", "props", "children"],
    additionalProperties: false,
  };
}

/** The checked-in schema file's text. */
export function renderTreeDumpSchema(schema: Schema): string {
  const document = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "scx tree dump",
    description: "Generated from schema/props.json by tools/schema/tree-dump.ts. Do not edit; run: bun run schema",
    $ref: "#/$defs/node",
    $defs: {
      id: NODE_ID,
      rect: RECT,
      node: { oneOf: [{ $ref: "#/$defs/element" }, { $ref: "#/$defs/text_node" }] },
      element: elementSchema(schema),
      text_node: TEXT_NODE,
    },
  };

  return JSON.stringify(document, null, 2) + "\n";
}
