import { OomolConnectorError, type OomolTeamClient } from "@waka/connector-client";
import { logOomolFailure } from "../../lib/upstream-events";
import { SEARCH_INLINE_RESULT_CHARS } from "./external-output";
import { record } from "./tool-support";

type Action = Record<string, unknown>;

/**
 * What an action's schema does not say and models keep getting wrong, by action. Search and integration_describe show it.
 * Add one only for a rejection seen repeatedly in real use.
 */
export const ACTION_TIPS: Record<string, string> = {
  "posthog.run_query": "HogQL rejects filtering, grouping, sorting or calculating on the whole properties column, such as toString(properties), JSONExtractKeys(properties) or any(properties). Select properties as it is, or name the one you need, like properties.$browser. To find property names, use posthog.list_property_definitions.",
};

/** Arguments of an action: those it cannot run without, with types, and the names of all others. */
type Arguments = { required?: string; other?: string };
type Hints = Arguments & { tip?: string };

function typeNames(schema: unknown): string[] {
  const { type, items, anyOf, oneOf } = record(schema) ?? {};
  const names = type ? [type].flat() : [anyOf, oneOf].flatMap(options => Array.isArray(options) ? options.flatMap(typeNames) : []);
  return [...new Set(names)].flatMap(name => {
    if (typeof name !== "string" || name === "null") return [];
    if (name !== "array") return name;
    const item = typeNames(items);
    return item.length > 1 ? `(${item.join("|")})[]` : `${item[0] ?? "any"}[]`;
  });
}

/** The top-level fields every valid input has. Of alternative input forms, only what all of them require. */
function requiredFields(schema: unknown): Map<string, unknown> {
  const { required, properties, anyOf, oneOf, allOf } = record(schema) ?? {};
  const fields = record(properties), found = new Map<string, unknown>();
  if (Array.isArray(required)) for (const name of required) if (typeof name === "string") found.set(name, fields?.[name]);
  if (Array.isArray(allOf)) for (const part of allOf) for (const [name, field] of requiredFields(part)) found.set(name, fields?.[name] ?? field);
  for (const forms of [anyOf, oneOf]) {
    const [first, ...others] = Array.isArray(forms) ? forms.map(requiredFields) : [];
    for (const [name, field] of first ?? []) if (others.every(form => form.has(name))) found.set(name, fields?.[name] ?? field);
  }
  return found;
}

/** Every top-level field of an input, including those of alternative input forms. */
function fieldNames(schema: unknown): string[] {
  const { properties, anyOf, oneOf, allOf } = record(schema) ?? {};
  return [...Object.keys(record(properties) ?? {}), ...[anyOf, oneOf, allOf].flatMap(forms => Array.isArray(forms) ? forms.flatMap(fieldNames) : [])];
}

function argumentsOf(action: Action): Arguments {
  const required = requiredFields(action.inputSchema);
  const other = [...new Set(fieldNames(action.inputSchema))].filter(name => !required.has(name));
  return {
    ...(required.size && { required: [...required].map(([name, field]) => `${name}: ${typeNames(field).join("|") || "any"}`).join(", ") }),
    ...(other.length && { other: other.join(", ") }),
  };
}

// The MCP results name an action `actionId`, the HTTP list `id`.
const actionName = ({ actionId, id }: Action) => String(actionId ?? id);

const CACHE_MS = 60 * 60_000;
const RETRY_MS = 60_000;
const LIST_TIMEOUT_MS = 10_000;
const WAIT_MS = 2_000;
// The catalog is the same for every team, so the service alone is the key.
const services = new Map<string, { arguments: Promise<Map<string, Arguments>>; expiresAt: number }>();

function argumentsInService(team: OomolTeamClient, service: string) {
  const cached = services.get(service);
  if (cached && cached.expiresAt > Date.now()) return cached.arguments;
  const entry: { arguments: Promise<Map<string, Arguments>>; expiresAt: number } = {
    expiresAt: Date.now() + CACHE_MS,
    arguments: team.listActions(service, { timeoutMs: LIST_TIMEOUT_MS })
      .then(actions => {
        if (!Array.isArray(actions)) throw new OomolConnectorError(502, "invalid_response", "Action list was not returned.");
        return new Map(actions.map((action: Action) => [actionName(action), argumentsOf(action)]));
      })
      .catch(error => {
        logOomolFailure(error);
        entry.expiresAt = Date.now() + RETRY_MS;
        return new Map<string, Arguments>();
      }),
  };
  services.set(service, entry);
  return entry.arguments;
}

/**
 * The arguments and tip of each search hit. A hit without a schema gets its arguments from its service's action list.
 * They are a hint, so a list that fails or takes too long is left out. A slow one still fills the cache for the next search.
 */
export async function actionHints(team: OomolTeamClient, actions: Action[]): Promise<Hints[]> {
  const found = new Map<string, Arguments>(), missing = new Set<string>();
  for (const action of actions) {
    if (record(action.inputSchema)) found.set(actionName(action), argumentsOf(action));
    else missing.add(String(action.service));
  }
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    new Promise<void>(resolve => { timer = setTimeout(resolve, WAIT_MS); }),
    Promise.all([...missing].map(async service => {
      for (const [action, names] of await argumentsInService(team, service)) if (!found.has(action)) found.set(action, names);
    })),
  ]);
  clearTimeout(timer);
  return actions.map(action => {
    const tip = ACTION_TIPS[actionName(action)];
    return { ...found.get(actionName(action)), ...(tip && { tip }) };
  });
}

/** A search result without the hints of connected apps that do not fit when it is shown inline. Nothing else is dropped. */
export function fitHints<T extends { actions: Action[] }>(result: T): T {
  const without = (...keys: (keyof Hints)[]): T => ({ ...result, actions: result.actions.map(action => action.source === "oomol"
    ? Object.fromEntries(Object.entries(action).filter(([key]) => !keys.includes(key as keyof Hints))) : action) });
  const choices = [result, without("other"), without("other", "tip")];
  return choices.find(choice => JSON.stringify(choice).length <= SEARCH_INLINE_RESULT_CHARS) ?? without("other", "tip", "required");
}
