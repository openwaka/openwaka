import {
  DOC_DATA_DEFAULT_REFRESH_MINUTES, DOC_DATA_MAX_FIELDS, DOC_DATA_MAX_REFRESH_MINUTES, DOC_DATA_MAX_SOURCES, DOC_DATA_MIN_REFRESH_MINUTES, DOC_DATA_NAME,
  db, DocDataFailure, docDataFingerprint, docDataNames, isDocDataSelection, readyCustomApis,
  type DocDataError, type DocDataSource,
} from "@waka/db";
import { z } from "zod";

import { describeDocData, docDataAccess, docDataAccounts, readDocDataSource, type DocDataAccess } from "../../lib/api/doc-data";
import type { Locale } from "../../lib/locale";
import { listReadyMcpServers } from "../../lib/mcp-oauth-lock";
import { chatAudience } from "./chat-audience";
import { chatConnectionAccounts } from "./connector-accounts";
import { targetUrl } from "./custom-api-request";
import { SETTINGS_LABELS, type Line } from "./settings-approval-copy";
import { requireMember, type MemberAuth } from "./tool-support";

const fixedInput = z.record(z.string(), z.unknown()).optional();

/** Live data as the model writes it: accounts, APIs and servers by the names it already sees in chat. */
export const docDataSchema = z.array(z.object({
  name: z.string().regex(DOC_DATA_NAME).describe("The name the page passes to waka.data()."),
  source: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("connector"), service: z.string().trim().min(1).max(100), actionId: z.string().trim().min(1).max(200),
      account: z.string().trim().min(1).max(100).optional().describe("Account label. Required when more than one is connected."),
      scope: z.enum(["personal", "team"]).optional(), input: fixedInput,
    }).strict(),
    z.object({
      type: z.literal("api"), api: z.string().trim().min(1).max(100).describe("Name of the team's REST API, or its slug."),
      path: z.string().max(2048), query: z.record(z.string(), z.string()).optional(),
    }).strict(),
    z.object({
      type: z.literal("mcp"), server: z.string().trim().min(1).max(200).describe("Name of the team MCP server, or its ID."),
      tool: z.string().trim().min(1).max(200), input: fixedInput,
    }).strict(),
  ]),
  select: z.object({
    rows: z.string().max(200).default("").describe("Dotted path to the list inside the result, such as data.items. Start inside output for a connector and inside body for an API. Empty when the result is the list."),
    fields: z.array(z.string().max(200)).min(1).max(DOC_DATA_MAX_FIELDS).describe("Only the fields the page shows, dotted when nested: id, owner.name. Everyone who can open the page can read them."),
    accountField: z.string().max(200).optional().describe("Sites with sign-in only. Dotted field name inside fields that identifies each client account. Clients only see rows whose value matches their account; omit for team-only data."),
  }).strict(),
  refreshMinutes: z.number().int().min(DOC_DATA_MIN_REFRESH_MINUTES).max(DOC_DATA_MAX_REFRESH_MINUTES).default(DOC_DATA_DEFAULT_REFRESH_MINUTES),
}).strict()).max(DOC_DATA_MAX_SOURCES);
type DocDataInput = z.output<typeof docDataSchema>;

function pick<T>(name: string, kind: string, rows: readonly T[], matches: (row: T) => boolean, label: (row: T) => string) {
  const found = rows.filter(matches);
  if (found.length === 1) return found[0]!;
  throw new Error(`Live data "${name}": choose one ${kind} by name. Available: ${JSON.stringify(rows.map(label))}.`);
}

async function resolveTarget(name: string, source: DocDataInput[number]["source"], orgId: string, userId: string | null) {
  const none = { connectionId: null, customApiId: null, mcpServerId: null }, same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (source.type === "connector") {
    // An account a teammate shares with this person is theirs to use in chat, not to show to others.
    const own = (await chatConnectionAccounts(orgId, userId, false, source.service))
      .filter(account => (account.scope === "team" || account.isOwner) && (!source.scope || account.scope === source.scope));
    const account = pick(name, `connected ${source.service} account and scope`, own, row => !source.account || same(row.label, source.account), row => `${row.label} (${row.scope})`);
    return { ...none, connectionId: account.id, operation: source.actionId, input: source.input ?? {} };
  }
  if (source.type === "api") {
    const api = pick(name, "team REST API", await readyCustomApis(orgId), row => same(row.name, source.api) || [row.id, row.slug, `api_${row.slug}_get`, `api:${row.id}:GET`].includes(source.api), row => row.name);
    targetUrl(api.baseUrl, source.path);
    return { ...none, customApiId: api.id, operation: source.path, input: source.query ?? {} };
  }
  const server = pick(name, "team MCP server", await listReadyMcpServers(orgId), row => same(row.name, source.server) || [row.id, `team-mcp-${row.id}`].includes(source.server), row => `${row.name} (${row.id})`);
  // integration_search names a tool together with its server.
  const prefix = `mcp:${server.id}:`;
  return { ...none, mcpServerId: server.id, operation: source.tool.startsWith(prefix) ? source.tool.slice(prefix.length) : source.tool, input: source.input ?? {} };
}

/**
 * Names become accounts this person may show in a Doc: the team's or, in a direct chat, their own. A source the Doc already
 * has keeps the member who approved it.
 */
export async function resolveDocData(
  input: DocDataInput,
  auth: MemberAuth,
  current: readonly DocDataSource[],
  { allowAccountField = false } = {},
): Promise<DocDataSource[]> {
  if (!input.length) return [];
  const { orgId, userId, memberId } = await requireMember(auth);
  const room = await chatAudience(auth);
  if (room.personalAccountsOnly) throw new Error("Team accounts are off in this channel. Set up live data in a direct chat with Waka.");
  if (new Set(input.map(({ name }) => name)).size !== input.length) throw new Error("Give each live data source its own name.");
  return Promise.all(input.map(async ({ name, source, select, refreshMinutes }) => {
    if (!allowAccountField && select.accountField !== undefined) {
      throw new Error(`Live data "${name}": accountField is only supported on Sites with sign-in.`);
    }
    if (!isDocDataSelection(select)) throw new Error(`Live data "${name}": list plain field paths such as id or owner.name, without wildcards, indexes or a field inside another listed field. If accountField is set, it must be included in fields.`);
    const target = await resolveTarget(name, source, orgId, room.audience === "direct" ? userId : null);
    // Postgres JSON cannot hold NUL.
    if (JSON.stringify([target.operation, target.input]).includes("\\u0000")) throw new Error(`Live data "${name}": remove control characters from the input.`);
    const resolved = { name, memberId: memberId ?? "", ...target, selection: select, refreshMinutes };
    return current.find(row => docDataFingerprint([row]) === docDataFingerprint([{ ...resolved, memberId: row.memberId }])) ?? resolved;
  }));
}

const FAILURES: Record<DocDataError, string> = {
  not_allowed: "cannot be live data. Only free, read-only calls that run without asking are allowed, through a team account or this person's own",
  rejected: "was rejected by the service. Run the same read in chat and check its input",
  shape: "has no valid list at select.rows (for spreadsheets, the first row must be column headers, and each selected column must appear once with no dots in its name). Run the same read in chat and check where its rows and headers are",
  sign_in: "needs a working sign-in for this account",
  timeout: "took too long to answer. Ask for fewer rows",
  too_large: "is too large. Ask for fewer rows or fields",
  unavailable: "is unavailable right now. Try again later",
};

/** One read of each new source before anyone is asked to approve it. Says what is wrong without quoting the service. */
export async function checkDocData(organizationId: string, sources: readonly DocDataSource[], read: (access: DocDataAccess, source: DocDataSource) => ReturnType<typeof readDocDataSource> = readDocDataSource) {
  const problems = await Promise.all(sources.map(async source => {
    try {
      const access = await docDataAccess(organizationId, source);
      if (!access) throw new DocDataFailure("not_allowed");
      const { missing } = await read(access, source);
      return missing.length ? `"${source.name}" has no plain value at ${missing.join(", ")} in any row` : null;
    } catch (error) {
      if (error instanceof DocDataFailure) return `"${source.name}" ${FAILURES[error.code]}`;
      throw error;
    }
  }));
  const found = problems.filter(problem => problem !== null);
  if (found.length) throw new Error(`Live data ${found.join(". Live data ")}. Nothing was published.`);
}

/** A page asking for a source nobody approved would stay empty forever. */
export function requireDocDataNames(html: string, sources: readonly DocDataSource[]) {
  const unknown = docDataNames(html).filter(name => !sources.some(source => source.name === name));
  if (unknown.length) throw new Error(`The page calls waka.data() for ${unknown.map(name => JSON.stringify(name)).join(", ")}, but data has no source with that name.`);
}

type Viewers = { visibility: "team" | "specific" | "public"; memberIds: readonly string[] };

/** The part of a review card that says who will see what. Every value the consent covers is written out. */
export async function docDataLines(sources: readonly DocDataSource[], { visibility, memberIds }: Viewers, locale: Locale): Promise<Line[]> {
  const labels = SETTINGS_LABELS[locale];
  const [described, members] = await Promise.all([
    describeDocData(sources),
    memberIds.length ? db.query.member.findMany({ where: { id: { in: [...memberIds] } }, columns: {}, with: { user: { columns: { name: true, email: true } } } }) : [],
  ]);
  const viewers = visibility === "public" ? labels.anyoneWithLink : visibility === "team" ? labels.wholeTeam
    : [labels.creatorAndAdmins, ...members.map(({ user }) => user.name?.trim() || user.email).sort()].join(", ");
  return [
    { label: labels.viewers, to: viewers },
    ...sources.flatMap(({ operation, input, selection: { rows, fields, accountField }, refreshMinutes }, index): Line[] => [
      { item: `${described[index]!.name} · ${described[index]!.account} (${described[index]!.personal ? labels.personalAccount : labels.teamAccount})` },
      { label: labels.reads, to: Object.keys(input).length ? `${operation} ${JSON.stringify(input)}` : operation },
      { label: labels.fields, to: (rows ? rows + ": " : "") + fields.join(", ") },
      ...(accountField ? [{ label: labels.clientViewers, to: labels.clientScopePrefix + accountField }] : []),
      { label: labels.refresh, to: `${refreshMinutes} min` },
    ]),
    sources.length ? labels.liveNote : labels.noLiveData,
  ];
}

/** Current sources in the shape publish_doc takes, so one can be changed without losing the others. */
export async function docDataInput(sources: readonly DocDataSource[]) {
  const accounts = await docDataAccounts(sources);
  return sources.map(({ name, operation, input, selection, refreshMinutes }, index) => {
    const account = accounts[index]!;
    return {
      name, select: selection, refreshMinutes,
      source: "service" in account ? { type: account.type, service: account.service, account: account.label, scope: account.personal ? "personal" : "team", actionId: operation, input }
        : account.type === "api" ? { type: account.type, api: account.label, path: operation, query: input }
          : { type: account.type, server: account.label, tool: operation, input },
    };
  });
}
