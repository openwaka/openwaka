import { defineState } from "eve/context";
import { record } from "./tool-support";

// Large query inputs may be offloaded from Eve's call history. Keep only the digests of rejected
// reads for this turn so the same request can be recognized after the next model step.
export const rejectedQueries = defineState<{ turnId: string; keys: string[] }>(
  "waka.connector.rejectedQueries", () => ({ turnId: "", keys: [] }),
);

function fieldNames(names: unknown[]) {
  return names.filter((name): name is string => typeof name === "string" && /^[\w.:/-]{1,100}$/.test(name))
    .slice(0, 20).join(", ");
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
  if (!missing.length && !extra) return null;
  const hints = [];
  if (missing.length) hints.push(`Missing required input: ${fieldNames(missing) || "check the action schema"}.`);
  if (extra) hints.push(`Unexpected input field. Accepted fields: ${fieldNames(Object.keys(fields ?? {})) || "check the action schema"}.`);
  return hints.join(" ");
}

export function scopeGuidance(action: Record<string, unknown>, scope: "personal" | "team") {
  const required = Array.isArray(action.requiredScopes) && fieldNames(action.requiredScopes);
  const who = scope === "team" ? "Ask a team admin to reconnect the team account" : "Ask the owner to reconnect their private account";
  return `The service denied permission.${required ? ` This action requires: ${required}.` : ""} ${who} on Integrations with the required permission, or ask the requester to choose an authorized account before trying again.`;
}
