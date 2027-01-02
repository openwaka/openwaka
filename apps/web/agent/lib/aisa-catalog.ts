import { record } from "./tool-support";

export type Param = { name: string; in: "path" | "query"; required: boolean; description?: string; schema: Record<string, unknown> | null };

export type CatalogOperation = {
  operationId: string;
  method: string;
  path: string;
  summary: string;
  description: string;
  capability: string | null;
  params: Param[];
  body: Record<string, unknown> | null;
  bodyRequired: boolean;
};

export function catalogText(value: unknown) {
  return typeof value === "string" && value.trim() ? value.replace(/\s+/g, " ").trim() : null;
}

function clip(value: string, limit: number) {
  return value.length <= limit ? value : value.slice(0, limit - 1) + "…";
}

export function parseParam(value: unknown): Param[] {
  const param = record(value);
  if (typeof param?.name !== "string" || (param.in !== "path" && param.in !== "query")) return [];
  const description = catalogText(param.description);
  return [{
    name: param.name, in: param.in, required: param.required === true,
    ...(description && { description }), schema: record(param.schema),
  }];
}

const SCHEMA_KEYS = ["type", "format", "enum", "const", "default", "pattern", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "minItems", "maxItems", "required"];

function trimSchema(value: unknown, depth: number): unknown {
  const schema = record(value);
  if (!schema) return value;
  const out: Record<string, unknown> = {};
  for (const key of SCHEMA_KEYS) {
    if (Object.hasOwn(schema, key)) out[key] = key === "enum" && Array.isArray(schema.enum) ? schema.enum.slice(0, 40) : schema[key];
  }
  const description = catalogText(schema.description);
  if (description) out.description = clip(description, depth <= 1 ? 300 : 160);
  if (depth >= 5) return out;
  const properties = record(schema.properties);
  if (properties) out.properties = Object.fromEntries(Object.entries(properties).map(([key, item]) => [key, trimSchema(item, depth + 1)]));
  if (schema.items) out.items = trimSchema(schema.items, depth + 1);
  for (const key of ["oneOf", "anyOf", "allOf"]) {
    if (Array.isArray(schema[key])) out[key] = (schema[key] as unknown[]).slice(0, 8).map((item) => trimSchema(item, depth + 1));
  }
  if (typeof schema.additionalProperties === "boolean") out.additionalProperties = schema.additionalProperties;
  else if (record(schema.additionalProperties)) out.additionalProperties = trimSchema(schema.additionalProperties, depth + 1);
  return out;
}

/** Hide the server-supplied field only in the copy shown to the model. */
export function operationInputs(op: CatalogOperation, hidden: "connectionId" | "profileId") {
  let body: Record<string, unknown> | null = null;
  if (op.body) {
    body = trimSchema(op.body, 0) as Record<string, unknown>;
    const properties = record(body.properties);
    if (properties) delete properties[hidden];
    if (Array.isArray(body.required)) body.required = body.required.filter((name) => name !== hidden);
  }
  const param = ({ name, required, description, schema }: Param) => ({
    name, required, ...(description && { description: clip(description, 300) }), ...(schema && { schema: trimSchema(schema, 1) }),
  });
  return {
    description: clip(op.description, 2_000),
    pathParams: op.params.filter((item) => item.in === "path").map(param),
    query: op.params.filter((item) => item.in === "query" && item.name !== hidden).map(param),
    body, bodyRequired: op.bodyRequired,
  };
}
