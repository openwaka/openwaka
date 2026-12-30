import { record } from "./tool-support";

function fieldNames(names: unknown[]) {
  return names.filter((name): name is string => typeof name === "string" && /^[\w.:/-]{1,100}$/.test(name))
    .slice(0, 20).join(", ");
}

/**
 * Models write Google Drive reads with parameters of Google's own API that the action does not take. `fields` only trims
 * the response, and the action already returns a fixed set. `supportsAllDrives` has another name on some actions.
 */
export function connectorInput(action: Record<string, unknown>, input: Record<string, unknown> = {}) {
  const fields = record(record(action.inputSchema)?.properties);
  if (action.service !== "googledrive" || action.operationType !== "read" || !fields) return input;
  const accepted = { ...input };
  const foreign = (name: string) => Object.hasOwn(accepted, name) && !Object.hasOwn(fields, name);
  if (foreign("fields")) delete accepted.fields;
  if (foreign("supportsAllDrives") && Object.hasOwn(fields, "includeSharedDrives")) {
    accepted.includeSharedDrives ??= accepted.supportsAllDrives;
    delete accepted.supportsAllDrives;
  }
  return accepted;
}

/** Sets of fields that a schema, or an object inside it such as `body`, declares as not allowed together. */
function conflictingFields(schema: Record<string, unknown>, input: Record<string, unknown>): string[][] {
  const rules = [schema, ...(Array.isArray(schema.allOf) ? schema.allOf : [])];
  const conflicts = rules.flatMap(rule => {
    const not = record(record(rule)?.not);
    // With any other keyword the rule depends on more than which fields are there. The service decides on those.
    if (!not || Object.keys(not).length !== 1 || !Array.isArray(not.required) || not.required.length < 2) return [];
    const names = not.required.filter((name): name is string => typeof name === "string");
    return names.length === not.required.length && names.every(name => Object.hasOwn(input, name)) ? [names] : [];
  });
  const nested = Object.entries(record(schema.properties) ?? {}).flatMap(([name, field]) => {
    const value = Object.hasOwn(input, name) ? record(input[name]) : null;
    const child = record(field);
    return value && child ? conflictingFields(child, value) : [];
  });
  return [...conflicts, ...nested];
}

export function connectorInputProblem(action: Record<string, unknown>, input: Record<string, unknown> = {}) {
  const schema = record(action.inputSchema);
  if (!schema) return null;
  const fields = record(schema.properties);
  const missing = Array.isArray(schema.required)
    ? schema.required.filter(name => typeof name === "string" && !Object.hasOwn(input, name)) : [];
  // Open objects and pattern-defined keys remain the provider's responsibility.
  const extra = schema.additionalProperties === false && !schema.patternProperties &&
    Object.keys(input).some(name => !fields || !Object.hasOwn(fields, name));
  const conflicts = conflictingFields(schema, input);
  if (!missing.length && !extra && !conflicts.length) return null;
  const hints = [];
  if (missing.length) hints.push(`Missing required input: ${fieldNames(missing) || "check the action schema"}.`);
  if (extra) hints.push(`Unexpected input field. Accepted fields: ${fieldNames(Object.keys(fields ?? {})) || "check the action schema"}.`);
  for (const names of conflicts) {
    hints.push(`These input fields cannot be used together: ${fieldNames(names) || "check the action schema"}. Leave one out.`);
  }
  return hints.join(" ");
}

/** `next`: who can give the account that permission, and where. */
export function scopeGuidance(action: Record<string, unknown>, next: string) {
  const required = Array.isArray(action.requiredScopes) && fieldNames(action.requiredScopes);
  return `The service denied permission.${required ? ` This action requires: ${required}.` : ""} If another connected account has access, use that one. Otherwise: ${next}`;
}
