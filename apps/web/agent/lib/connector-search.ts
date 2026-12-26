import type { OomolTeamClient } from "@waka/connector-client";
import { logOomolFailure } from "../../lib/upstream-events";
import { SEARCH_INLINE_RESULT_CHARS } from "./external-output";
import { record } from "./tool-support";

type Action = Record<string, unknown>;

/**
 * What an action's schema does not say and models keep getting wrong, by action. Shown wherever a model meets the action: search and connector_get_action.
 * Add one only for a rejection seen in real use, and only if a comparison shows that it helps.
 */
export const ACTION_TIPS: Record<string, string> = {
  "posthog.run_query": "HogQL rejects filtering, grouping, sorting or calculating on the whole properties column, such as toString(properties), JSONExtractKeys(properties) or any(properties). Select properties as it is, or name the one you need, like properties.$browser. To find property names, use posthog.list_property_definitions.",
};

/** Arguments of an action: those it cannot run without, with types, and the names of all others. */
type Arguments = { required?: string; other?: string };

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
      .then(actions => new Map(actions.map(action => [actionName(action), argumentsOf(action)])))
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
 * The arguments of search hits, by action. A hit without a schema gets them from its service's action list.
 * That is a hint, so a list that fails or takes too long is left out. A slow one still fills the cache for the next search.
 */
export async function argumentsByAction(team: OomolTeamClient, actions: Action[]) {
  const found = new Map<string, Arguments>(), missing = new Set<string>();
  for (const action of actions) {
    if (record(action.inputSchema)) found.set(actionName(action), argumentsOf(action));
    else missing.add(String(action.service));
  }
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    new Promise<void>(resolve => { timer = setTimeout(resolve, WAIT_MS); }),
    Promise.all([...missing].map(async service => {
      for (const [action, names] of await argumentsInService(team, service)) found.set(action, names);
    })),
  ]);
  clearTimeout(timer);
  return found;
}

/** The hits with their arguments and tips, as far as they fit in a result shown inline. The hits always stay. */
export function searchResult<T extends Action>(actions: T[], names: Map<string, Arguments>) {
  type Hit = T & Arguments & { tip?: string };
  const hits = (keep: (keyof Arguments | "tip")[]) => ({
    actions: actions.map((action): Hit => {
      const hints: Record<string, string | undefined> = { ...names.get(actionName(action)), tip: ACTION_TIPS[actionName(action)] };
      return { ...action, ...Object.fromEntries(keep.flatMap(key => hints[key] ? [[key, hints[key]]] : [])) };
    }),
  });
  const choices = [hits(["required", "other", "tip"]), hits(["required", "tip"]), hits(["required"])];
  return choices.find(choice => JSON.stringify(choice).length <= SEARCH_INLINE_RESULT_CHARS) ?? hits([]);
}
