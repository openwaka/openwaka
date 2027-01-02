import { callSlackApi } from "eve/channels/slack";
import { z } from "zod";

import { exactSlackMember, MissingScope, missingScope, UNCONFIRMED } from "./slack-channel-manage";
import { sanitizedSlackError, verificationApi } from "./slack-channel-meta";
import { accessibleFile, unavailableFile, verifiedFileChat, type Chat } from "./slack-file-access";
import type { SlackUser } from "./slack-member";
import { fetchSlackDirectory, slackContact } from "./team-directory";
import { record, type MemberAuth } from "./tool-support";

const UNAVAILABLE = unavailableFile("list");
const LIMITED = "Slack is limiting requests. Wait a minute before continuing.";
const NO_SCHEMA = "Slack did not return usable list columns. Read the list again before changing it.";
const fileId = /^F[A-Z0-9]+$/;
const columns = z.array(z.object({
  id: z.string().min(1), key: z.string().optional(), name: z.string().min(1), type: z.string(),
  options: z.object({ choices: z.array(z.object({ label: z.string(), value: z.string() })).nullish() }).nullish(),
})).min(1);
type Column = z.infer<typeof columns>[number];
type Values = Record<string, string | number | boolean>;
type Changes = { add?: Values[]; update?: { row: string; values: Values }[]; remove?: string[] };
type NewColumn = { name: string; type: string; choices?: string[]; decimals?: number };

async function request(chat: Chat, operation: string, body: object, signal: AbortSignal) {
  const writing = operation !== "files.info" && operation !== "slackLists.items.list" && operation !== "users.info";
  const api = verificationApi(AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
  const response = await callSlackApi({ botToken: chat.connection.botToken, operation, body, api }).catch(() => null);
  if (response?.ok === true) return response;
  const code = sanitizedSlackError(response?.error);
  if (code === "missing_scope") throw await missingScope(chat.connection.botToken);
  if (code === "ratelimited") throw new Error(LIMITED);
  if (code === "lists_disabled_user_team" || code.startsWith("free_team")) {
    throw new Error("Slack Lists need a paid Slack plan and must be enabled in this workspace. Offer a Setall Doc or a table instead.");
  }
  if (operation === "files.info" || code === "list_not_found" || code === "permission_denied") throw new Error(UNAVAILABLE);
  if (code.startsWith("restricted_action")) throw new Error("Slack workspace policy blocks this action.");
  if (code === "over_row_maximum") throw new Error("This Slack List has reached its row limit.");
  if (code === "over_column_maximum") throw new Error("There are too many columns for a Slack List. Request fewer columns.");
  if (code === "invalid_option_id") throw new Error("Slack rejected a choice. Read the list for current options.");
  if (writing && ["invalid_response", "internal_error", "fatal_error", "request_timeout", "service_unavailable"].includes(code)) {
    throw new Error(UNCONFIRMED);
  }
  throw new Error(`Slack could not complete the request (${code}).`);
}

function schemaFrom(raw: unknown) {
  const obj = record(raw);
  const nested = record(obj?.list);
  for (const source of [record(nested?.list_metadata), record(obj?.list_metadata), nested, obj]) {
    const parsed = columns.safeParse(source?.schema);
    if (parsed.success) return parsed.data;
  }
}

function newSchema(input: NewColumn[], rows: Values[] = []) {
  const primary = input.findIndex(c => c.type === "text");
  if (primary < 0) throw new Error("Include a text column for the task name.");
  if (new Set(input.map(c => c.name)).size !== input.length) throw new Error("Use distinct column names.");
  return input.map(({ name, type, choices, decimals }, i) => {
    const column = { key: `column_${i + 1}`, name, type };
    if (type === "select") {
      if (!choices?.length || new Set(choices).size !== choices.length) throw new Error(`Provide distinct choices for ${name}.`);
      return { ...column, options: { format: "single_select", choices: choices.map((label, j) =>
        ({ label, value: `option_${j + 1}`, color: "blue" })) } };
    }
    if (choices) throw new Error("Only select columns take choices.");
    if (type === "user") return { ...column, options: { format: "single_entity" } };
    if (type === "number") {
      // Slack rounds what it shows to this many places, and to whole numbers by default.
      const needed = rows.map(row => String(row[name] ?? "").split(".")[1]?.length ?? 0);
      return { ...column, options: { precision: decimals ?? Math.min(Math.max(0, ...needed), 4) } };
    }
    return i === primary ? { ...column, is_primary_column: true } : column;
  });
}

// Reuse a complete directory and verified mentions only within this batch.
function memberResolver(chat: Chat, signal: AbortSignal) {
  const verified = new Set<string>();
  let directory: Awaited<ReturnType<typeof fetchSlackDirectory>> | undefined;
  return async (value: string) => {
    const id = /^<@([UW][A-Z0-9]+)(?:\|[^>]*)?>$/.exec(value)?.[1] ?? (/^(?=.*\d)[UW][A-Z0-9]+$/.test(value) ? value : undefined);
    if (id) {
      if (!verified.has(id)) {
        const info = await request(chat, "users.info", { user: id }, signal);
        if (!slackContact(info.user as SlackUser, id, chat.teamId)) throw new Error("Choose an active full member of this Slack workspace.");
        verified.add(id);
      }
      return id;
    }
    directory ??= await fetchSlackDirectory(chat.connection.botToken, chat.teamId, signal);
    if (directory.status !== "ok") throw new Error("Cannot verify the complete Slack directory. Ask for a Slack mention.");
    return exactSlackMember(directory.users, value);
  };
}

async function cell(column: Column, value: Values[string], member: ReturnType<typeof memberResolver>) {
  const { type, name } = column;
  switch (type) {
    case "text":
      if (typeof value === "string") return { rich_text: [{ type: "rich_text", elements: [
        { type: "rich_text_section", elements: [{ type: "text", text: value }] },
      ] }] };
      break;
    case "number":
      if (typeof value === "number") return { number: [value] };
      break;
    case "checkbox":
      if (typeof value === "boolean") return { checkbox: value };
      break;
    case "date":
      if (z.iso.date().safeParse(value).success) return { date: [value] };
      break;
    case "link":
      if (z.url({ protocol: /^https?$/ }).safeParse(value).success) return { link: [{ original_url: value }] };
      break;
    case "user":
      if (typeof value === "string") return { user: [await member(value.trim())] };
      break;
    case "select": {
      const choices = column.options?.choices ?? [];
      const matches = choices.filter(c => c.label === value);
      if (matches.length !== 1) throw new Error(`Choose one of the following for ${name}: ${choices.map(c => c.label).join(", ")}.`);
      return { select: [matches[0].value] };
    }
    default: throw new Error(`Setall cannot write to ${name} (${type}).`);
  }
  throw new Error(`Invalid ${type} value for ${name}.`);
}

async function changeRows(chat: Chat, list_id: string, schema: Column[] | undefined, input: Changes, signal: AbortSignal) {
  const member = memberResolver(chat, signal);
  const results = [];
  let stopped = false;
  const actions = [
    ...(input.add ?? []).map((values, i) => ({ action: "add" as const, index: i + 1, values })),
    ...(input.update ?? []).map(change => ({ action: "update" as const, ...change })),
    ...(input.remove ?? []).map(row => ({ action: "remove" as const, row, values: undefined })),
  ];
  for (const { values, ...target } of actions) {
    if (stopped || signal.aborted) {
      results.push({ ...target, status: "not changed", reason: "Stopped before this row." });
      continue;
    }
    try {
      if (target.action === "remove") {
        await request(chat, "slackLists.items.delete", { list_id, id: target.row }, signal);
      } else {
        if (!schema) throw new Error(NO_SCHEMA);
        const entries = Object.entries(values ?? {});
        if (!entries.length || entries.length > 100) throw new Error("Pass 1–100 cells per row.");
        const fields = [];
        for (const [name, value] of entries) {
          const matches = schema.filter(c => c.name === name);
          if (matches.length !== 1) throw new Error(`${matches.length ? "Ambiguous" : "Unknown"} column "${name}".`);
          fields.push({ column_id: matches[0].id, ...await cell(matches[0], value, member) });
        }
        if (target.action === "add") {
          const response = await request(chat, "slackLists.items.create", { list_id, initial_fields: fields }, signal);
          const id = record(response.item)?.id;
          results.push({ ...target, status: "changed", ...(typeof id === "string" && { row: id }) });
          continue;
        }
        const cells = fields.map(field => ({ row_id: target.row, ...field }));
        await request(chat, "slackLists.items.update", { list_id, cells }, signal);
      }
      results.push({ ...target, status: "changed" });
    } catch (error) {
      const reason = (error as Error).message;
      stopped = error instanceof MissingScope || [LIMITED, UNCONFIRMED, UNAVAILABLE].includes(reason);
      results.push({ ...target, status: reason === UNCONFIRMED ? "unconfirmed" : "not changed", reason });
    }
  }
  return { ok: results.every(r => r.status === "changed"), results };
}

export async function createList(auth: MemberAuth, input: { title: string; columns: NewColumn[]; rows?: Values[] }, signal: AbortSignal) {
  if ((input.rows?.length ?? 0) > 50) throw new Error("Add up to 50 rows at once.");
  const chat = await verifiedFileChat(auth, "list", true, signal);
  const created = await request(chat, "slackLists.create", { name: input.title, schema: newSchema(input.columns, input.rows) }, signal);
  const { list_id } = created;
  if (typeof list_id !== "string" || !fileId.test(list_id)) throw new Error(UNCONFIRMED);
  const recipients = chat.audience === "direct" || chat.canvas ? { user_ids: [chat.slackUserId] } : { channel_ids: [chat.channelId] };
  try {
    await request(chat, "slackLists.access.set", { list_id, access_level: "write", ...recipients }, signal);
  } catch (error) {
    // Slack Lists has no list deletion method, and files.delete is outside the granted scopes.
    const reason = (error as Error).message;
    const status = reason === UNCONFIRMED ? "sharing is unconfirmed" : "it was not shared";
    throw new Error(`List ${list_id} exists but ${status}. No rows were added. Do not recreate it. ${reason}`);
  }
  const result = await changeRows(chat, list_id, schemaFrom(created), { add: input.rows }, signal);
  const info = await request(chat, "files.info", { file: list_id }, signal).catch(() => null);
  const link = record(info?.file)?.permalink;
  const shared = { ...result, title: input.title };
  if (typeof link !== "string" || !link) {
    return { ...shared, list: list_id, note: "List created and shared. Check Slack for its link. Do not create it again." };
  }
  return { ...shared, list: link, ...(!result.ok && { note: "List created and shared. Check the row results. Do not create it again." }) };
}

async function openList(auth: MemberAuth, list: string, write: boolean, signal: AbortSignal) {
  const chat = await verifiedFileChat(auth, "list", write, signal);
  const list_id = fileId.test(list) ? list :
    /^https:\/\/(?:[\w-]+\.)*slack\.com\/lists\/T[A-Z0-9]+\/(F[A-Z0-9]+)\/?(?:[?#].*)?$/.exec(list)?.[1];
  if (!list_id) throw new Error(UNAVAILABLE);
  const info = await request(chat, "files.info", { file: list_id }, signal);
  const file = await accessibleFile(chat, "list", list_id, info.file, signal);
  if (write && !file.canEdit) throw new Error(UNAVAILABLE);
  return { chat, list_id, file, metadata: info.file };
}

export async function editList(auth: MemberAuth, input: Changes & { list: string }, signal: AbortSignal) {
  if ((input.add?.length ?? 0) > 50) throw new Error("Add up to 50 rows at once.");
  if (!input.add?.length && !input.update?.length && !input.remove?.length) throw new Error("Pass add, update or remove.");
  const { chat, list_id, file, metadata } = await openList(auth, input.list, true, signal);
  let schema = schemaFrom(metadata);
  if (!schema && (input.add?.length || input.update?.length)) {
    const page = await request(chat, "slackLists.items.list", { list_id, limit: 1, include_list: true }, signal);
    schema = schemaFrom(page);
    if (!schema) throw new Error(NO_SCHEMA);
  }
  return { list: file.permalink, ...await changeRows(chat, list_id, schema, input, signal) };
}

const pageSchema = z.object({
  items: z.array(z.object({ id: z.string().min(1), fields: z.array(z.record(z.string(), z.unknown())) })),
  response_metadata: z.object({ next_cursor: z.string().nullish() }).nullish(),
  has_more: z.boolean().optional(),
});

function plainText(value: unknown): string {
  if (Array.isArray(value)) return value.map(plainText).join("");
  const node = record(value);
  if (!node) return String(value ?? "");
  if (node.user_id) return `<@${node.user_id}>`;
  return plainText(node.original_url ?? node.text ?? node.url ?? node.elements);
}

function readable(column: Column, field: Record<string, unknown>) {
  const type = column.type === "todo_assignee" ? "user" : column.type === "todo_completed" ? "checkbox"
    : column.type === "todo_due_date" ? "date" : column.type;
  const raw = field[type] ?? field[column.type] ?? field.rich_text ?? field.value ?? field.text;
  if (type === "text") return plainText(raw);
  if (type === "select" && !field.select && field.text) return plainText(field.text);
  if (!["number", "date", "checkbox", "select", "user", "link"].includes(type)) return plainText(field.text ?? raw);
  const values = (Array.isArray(raw) ? raw : [raw]).map(value => {
    if (type === "select") return column.options?.choices?.find(c => c.value === value)?.label ?? plainText(value);
    if (type === "user" && typeof value === "string" && /^[UW][A-Z0-9]+$/.test(value)) return `<@${value}>`;
    if (typeof value === "boolean" || typeof value === "number") return value;
    return plainText(value);
  });
  return values.length === 1 ? values[0] : values;
}

export async function readList(auth: MemberAuth, input: { list: string; cursor?: string }, signal: AbortSignal) {
  const { chat, list_id, file, metadata } = await openList(auth, input.list, false, signal);
  const response = await request(chat, "slackLists.items.list", {
    list_id, limit: 20, include_list: true, ...(input.cursor && { cursor: input.cursor }),
  }, signal);
  const page = pageSchema.safeParse(response).data;
  if (!page) throw new Error(UNAVAILABLE);
  const schema = schemaFrom(response) ?? schemaFrom(metadata);
  if (!schema) throw new Error(NO_SCHEMA);
  const cursor = page.response_metadata?.next_cursor;
  // Keep every row ID on the page. Dropping trailing rows would skip them at the next cursor.
  let truncated = false;
  let columnBudget = 6_000;
  const descriptions = schema.flatMap(({ name, type, options }) => {
    const column = { name, type, choices: options?.choices?.map(c => c.label) };
    const size = JSON.stringify(column).length + 1;
    if (size > columnBudget) {
      truncated = true;
      return [];
    }
    columnBudget -= size;
    return [column];
  });
  const rows = page.items.map(({ id, fields }) => {
    let budget = 20_000 / page.items.length;
    const values = Object.fromEntries(fields.flatMap(field => {
      const column = schema.find(c => field.column_id ? c.id === field.column_id : c.key && c.key === field.key);
      if (!column) return [];
      const value = readable(column, field);
      const size = JSON.stringify({ [column.name]: value }).length;
      if (size <= budget) {
        budget -= size;
        return [[column.name, value]];
      }
      // A long description should not hide a later due date or completion flag.
      truncated = true;
      const preview = String(value).slice(0, Math.floor(budget / 4)) + "…";
      const cost = JSON.stringify({ [column.name]: preview }).length;
      if (cost > budget) return [];
      budget -= cost;
      return [[column.name, preview]];
    }));
    return { id, values };
  });
  return {
    title: file.title, list: file.permalink, canEdit: file.canEdit, columns: descriptions, rows,
    ...(truncated ? { truncated: true } : {}), ...(cursor && { cursor }),
    ...(cursor || page.has_more ? { note: cursor ? "More rows available. Pass cursor to continue." : "More rows exist but Slack returned no cursor." } : {}),
  };
}
