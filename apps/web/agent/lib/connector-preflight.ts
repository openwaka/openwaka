import type { ConnectionAccount } from "@waka/db";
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

export function scopeGuidance(action: Record<string, unknown>, { scope, sharedBy }: Pick<ConnectionAccount, "scope" | "sharedBy">) {
  const required = Array.isArray(action.requiredScopes) && fieldNames(action.requiredScopes);
  const reconnect = scope === "team" ? "Have the member who connected the team account or a team admin reconnect it"
    : sharedBy ? `Ask ${sharedBy}, who shares this account, to reconnect it` : "Reconnect your private account";
  return `The service denied permission.${required ? ` This action requires: ${required}.` : ""} Choose an account with access, or reconnect on Integrations. If your team uses its own OAuth app, first ask a team admin to enable the required permission in the service’s connection settings. ${reconnect} with that permission before trying again.`;
}
