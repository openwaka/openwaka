import type { OomolTeamClient } from "@waka/connector-client";
import { logOomolFailure } from "../../lib/upstream-events";
import { SEARCH_INLINE_RESULT_CHARS } from "./external-output";
import { record } from "./tool-support";

type Action = Record<string, unknown>;

/** What a model needs to know about a service beyond its schemas. Every action and argument named here is checked against connector-note-actions.json. */
export const USAGE_NOTES: Record<string, string> = {
  notion: `- Start with \`notion.search\`. It matches titles only and sees only what was shared with the connection, so no hit can mean no access.
- Table rows live in a data source. Its ID is not the database ID: take it from \`notion.search\` or from "data_sources" in \`notion.retrieve_database\`.
- Read \`notion.retrieve_data_source\` before filtering or writing rows, and use its names, types and options exactly.
- \`notion.query_data_source\`: a \`filter\` condition is {"property":"<name>","<property type>":{"<operator>":<value>}} with one operator. A range is two conditions in {"and":[...]}. While "has_more" is true the rows are incomplete: repeat with \`startCursor\`.
- \`notion.create_page\`: for a row send \`parent\` {"data_source_id":"<id>"} and \`properties\`, each wrapped in its type, like {"<name>":{"select":{"name":"<option>"}}}. For a subpage send \`parentId\` and \`title\`. Do not mix the two forms.
- A person (owner, assignee) is set by user ID: find it with \`notion.list_users\`, then send {"<name>":{"people":[{"id":"<user id>"}]}} in \`properties\` of \`notion.create_page\` or \`notion.update_page\`. The list leaves out guests and may be refused. If you cannot set a person who was asked for, say so.
- \`notion.update_page\` keeps properties you leave out, but a list (relation, people, multi-select) is replaced whole: resend what must stay.
- \`notion.append_block_children\`: at most 100 \`children\` per call, 2,000 characters per text.`,
};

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
  const { required, properties, anyOf, oneOf } = record(schema) ?? {};
  const fields = record(properties), found = new Map<string, unknown>();
  if (Array.isArray(required)) for (const name of required) if (typeof name === "string") found.set(name, fields?.[name]);
  for (const forms of [anyOf, oneOf]) {
    const [first, ...others] = Array.isArray(forms) ? forms.map(requiredFields) : [];
    for (const [name, field] of first ?? []) if (others.every(form => form.has(name))) found.set(name, fields?.[name] ?? field);
  }
  return found;
}

/** The arguments an action cannot run without, such as "pageId: string, properties: object". */
function requiredArguments(action: Action) {
  return [...requiredFields(action.inputSchema)].map(([name, field]) => `${name}: ${typeNames(field).join("|") || "any"}`).join(", ");
}

// The MCP results name an action `actionId`, the HTTP list `id`.
const actionName = ({ actionId, id }: Action) => String(actionId ?? id);

const CACHE_MS = 60 * 60_000;
const RETRY_MS = 60_000;
const LIST_TIMEOUT_MS = 10_000;
const WAIT_MS = 2_000;
// The catalog is the same for every team, so the service alone is the key.
const services = new Map<string, { required: Promise<Map<string, string>>; expiresAt: number }>();

function requiredInService(team: OomolTeamClient, service: string) {
  const cached = services.get(service);
  if (cached && cached.expiresAt > Date.now()) return cached.required;
  const entry: { required: Promise<Map<string, string>>; expiresAt: number } = {
    expiresAt: Date.now() + CACHE_MS,
    required: team.listActions(service, { timeoutMs: LIST_TIMEOUT_MS })
      .then(actions => new Map(actions.map(action => [actionName(action), requiredArguments(action)])))
      .catch(error => {
        logOomolFailure(error);
        entry.expiresAt = Date.now() + RETRY_MS;
        return new Map<string, string>();
      }),
  };
  services.set(service, entry);
  return entry.required;
}

/**
 * The required arguments of search hits, by action. A hit without a schema gets them from its service's action list.
 * That is a hint, so a list that fails or takes too long is left out. A slow one still fills the cache for the next search.
 */
export async function requiredByAction(team: OomolTeamClient, actions: Action[]) {
  const found = new Map<string, string>(), missing = new Set<string>();
  for (const action of actions) {
    if (record(action.inputSchema)) found.set(actionName(action), requiredArguments(action));
    else missing.add(String(action.service));
  }
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    new Promise<void>(resolve => { timer = setTimeout(resolve, WAIT_MS); }),
    Promise.all([...missing].map(async service => {
      for (const [action, required] of await requiredInService(team, service)) found.set(action, required);
    })),
  ]);
  clearTimeout(timer);
  return found;
}

/** The hits with their required arguments and usage notes, as far as they fit in a result shown inline. The hits always stay. */
export function searchResult<T extends Action>(actions: T[], required: Map<string, string>) {
  type Result = { notes?: Record<string, string>; actions: (T & { required?: string })[] };
  const notes = Object.fromEntries(Object.entries(USAGE_NOTES).filter(([service]) => actions.some(action => action.service === service)));
  const detailed = actions.map(action => {
    const names = required.get(actionName(action));
    return names ? { ...action, required: names } : action;
  });
  const choices: Result[] = [{ ...(Object.keys(notes).length && { notes }), actions: detailed }, { actions: detailed }];
  return choices.find(choice => JSON.stringify(choice).length <= SEARCH_INLINE_RESULT_CHARS) ?? { actions } as Result;
}
