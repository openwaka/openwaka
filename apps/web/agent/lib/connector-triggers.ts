import { OomolConnectorError, OomolProjectClient, oomolProjectConfigFromEnv, type SaasProxyRequest } from "@waka/connector-client";
import {
  claimConnectorPolls, connectionAccountStatus, db, enqueueEvent, finishConnectorPoll, listConnectionToolPolicies, markConnectionExpired,
} from "@waka/db";
import type { RouteHandlerArgs } from "eve/channels";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { triggerServiceName } from "../../lib/connector-trigger-services";
import { notifyConnectorExpired } from "../../lib/notification-emails";
import { logOomolFailure } from "../../lib/upstream-events";
import { dispatchEvents } from "./event-dispatch";
import { record } from "./tool-support";

const MAX_SOURCES = 20;
const MAX_EVENTS = 20;
const MAX_SEEN = 200;
const LIST_SIZE = 100;
const POLL_MS = 60_000;
const MAX_BACKOFF_MS = 15 * 60_000;
const DEADLINE_MS = 90_000;
const LEASE_MS = 5 * 60_000;
// Providers can list an item minutes after its timestamp. Read this far back and drop what was already seen.
const OVERLAP_MS = 5 * 60_000;
// After a longer gap, old events are noise. Start again from the present.
const STALE_MS = 24 * 60 * 60_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

type Fields = Record<string, unknown>;
type Call = (request: Omit<SaasProxyRequest, "method"> & { method?: SaasProxyRequest["method"] }) => Promise<Fields>;
/** `event` reads the details of an unseen item, or returns null when the item is not one to report. */
type Item = { id: string; event: () => Promise<Fields | null> | Fields | null };
/** `more` means the cursor stops before the present, so the window has to stay open for the next page. */
type Poll = { items: Item[]; cursor?: string; more?: boolean };

/** To support another service, add its adapter to ADAPTERS and its name to TRIGGER_SERVICES. */
type Adapter = {
  service: string;
  config: z.ZodType<Record<string, string | undefined>>;
  /** Tools that read the same data. Turning one off for the account also stops its triggers. */
  tools: string[];
  /** The provider position to start from. Adapters without one start from the current time. */
  start?: (call: Call) => Promise<string>;
  /** Items since a time or the cursor, oldest first. */
  poll: (call: Call, config: Record<string, string | undefined>, since: Date, cursor: string) => Promise<Poll>;
};

const list = (value: unknown) => (Array.isArray(value) ? value : []).map(record).filter(item => item !== null);
const text = (value: unknown, max = 500) => typeof value === "string" && value ? value.slice(0, max) : null;
const time = (value: unknown) => typeof value === "string" ? Date.parse(value) || 0 : 0;

const gmail: Adapter = {
  service: "gmail",
  config: z.object({ query: z.string().trim().min(1).max(500).optional() }).strict(),
  tools: ["gmail.fetch_emails", "gmail.search_threads", "gmail.list_threads", "gmail.get_message"],
  async poll(call, { query }, since) {
    const after = `after:${Math.floor(since.getTime() / 1000)}`;
    // The connector's Gmail address already ends in /gmail/v1.
    const page = await call({ endpoint: "/users/me/messages", query: { q: query ? `(${query}) ${after}` : after, maxResults: LIST_SIZE } });
    return {
      items: list(page.messages).reverse().map(({ id }) => ({
        id: String(id),
        async event() {
          const message = await call({ endpoint: `/users/me/messages/${encodeURIComponent(String(id))}`, query: { format: "metadata" } });
          const labels = Array.isArray(message.labelIds) ? message.labelIds : [];
          if (labels.includes("DRAFT") || (labels.includes("SENT") && !labels.includes("INBOX"))) return null;
          const headers = list(record(message.payload)?.headers);
          const header = (name: string) => text(headers.find(item => String(item.name).toLowerCase() === name)?.value);
          return {
            id: message.id, threadId: message.threadId, from: header("from"), subject: header("subject"),
            snippet: text(message.snippet, 1000), date: header("date"),
          };
        },
      })),
    };
  },
};

const FILE_FIELDS = "id,name,mimeType,webViewLink,modifiedTime,sharedWithMeTime,trashed,lastModifyingUser(displayName,me)";
const COMMENT_FIELDS = "id,content,createdTime,author(displayName,me),quotedFileContent(value)";

const googledrive: Adapter = {
  service: "googledrive",
  config: z.object({
    fileId: z.string().regex(/^[\w-]{10,200}$/).optional(),
    eventKind: z.enum(["comment", "change"]).optional(),
  }).strict(),
  tools: ["googledrive.changes.list", "googledrive.comments.list"],
  async start(call) {
    const token = (await call({ endpoint: "/drive/v3/changes/startPageToken", query: { supportsAllDrives: true } })).startPageToken;
    if (typeof token !== "string") throw new Error("Drive returned no start token");
    return token;
  },
  async poll(call, { fileId, eventKind }, since, cursor) {
    const page = await call({ endpoint: "/drive/v3/changes", query: {
      // Every changed file costs a comment lookup, unless one file is pinned.
      pageToken: cursor, pageSize: fileId ? 1000 : MAX_EVENTS, includeRemoved: false, supportsAllDrives: true, includeItemsFromAllDrives: true,
      fields: `nextPageToken,newStartPageToken,changes(fileId,file(${FILE_FIELDS}))`,
    } });
    const changed = list(list(page.changes).map(change => change.file)).filter(file => !file.trashed && (!fileId || file.id === fileId));
    // Drive does not list a file as changed for every comment, so a pinned file is always read.
    const files = !fileId || changed.length ? changed : [await call({
      endpoint: `/drive/v3/files/${encodeURIComponent(fileId)}`, query: { supportsAllDrives: true, fields: FILE_FIELDS },
    })];
    const items = await Promise.all(files.map(file => driveItems(call, file, since, eventKind)));
    return { items: items.flat(), cursor: String(page.nextPageToken ?? page.newStartPageToken ?? cursor), more: Boolean(page.nextPageToken) };
  },
};

async function driveItems(call: Call, file: Fields, since: Date, eventKind?: string): Promise<Item[]> {
  const id = String(file.id);
  const base = { fileId: id, fileName: text(file.name), webViewLink: text(file.webViewLink, 1000) };
  // Opening or moving a file also lists it as changed. Report edits and files that were newly shared.
  const touched = Math.max(time(file.modifiedTime), time(file.sharedWithMeTime));
  const editor = record(file.lastModifyingUser);
  const items: Item[] = eventKind === "comment" || touched < since.getTime() ? [] : [{ id: `change:${id}:${touched}`, event: () => ({
    ...base, eventKind: "change", author: text(editor?.displayName), byConnectedAccount: editor?.me === true, modifiedTime: new Date(touched).toISOString(),
  }) }];
  if (eventKind === "change" || file.mimeType === "application/vnd.google-apps.folder") return items;
  const { comments } = await call({ endpoint: `/drive/v3/files/${encodeURIComponent(id)}/comments`, query: {
    startModifiedTime: since.toISOString(), pageSize: MAX_EVENTS, fields: `comments(${COMMENT_FIELDS},replies(${COMMENT_FIELDS.split(",quoted")[0]}))`,
  } });
  for (const comment of list(comments)) {
    // A reply can mention someone too. Resolving a thread adds a reply without text.
    for (const entry of [comment, ...list(comment.replies)]) {
      if (time(entry.createdTime) < since.getTime() || !entry.content) continue;
      const author = record(entry.author);
      items.push({ id: `comment:${comment.id}:${entry.id}`, event: () => ({
        ...base, eventKind: "comment", commentId: comment.id, author: text(author?.displayName), byConnectedAccount: author?.me === true,
        content: text(entry.content, 4000), quotedText: text(record(comment.quotedFileContent)?.value, 1000), modifiedTime: entry.createdTime,
      }) });
    }
  }
  return items;
}

const LINEAR_QUERY = `query Issues($first: Int!, $filter: IssueFilter) {
  issues(first: $first, orderBy: updatedAt, filter: $filter) {
    nodes { id identifier title url updatedAt priorityLabel state { name } assignee { name } }
  }
}`;

const linear: Adapter = {
  service: "linear",
  config: z.object({ teamKey: z.string().regex(/^[A-Za-z0-9]{1,10}$/).toUpperCase().optional() }).strict(),
  tools: ["linear.list_linear_issues", "linear.search_issues"],
  async poll(call, { teamKey }, since) {
    const result = await call({ endpoint: "/graphql", method: "POST", body: { query: LINEAR_QUERY, variables: {
      first: LIST_SIZE, filter: { updatedAt: { gte: since.toISOString() }, ...(teamKey && { team: { key: { eq: teamKey } } }) },
    } } });
    const issues = record(record(result.data)?.issues);
    if (list(result.errors).length || !issues) throw new Error("Linear rejected the query");
    // Linear lists the latest update first.
    return { items: list(issues.nodes).reverse().map(issue => ({ id: `${issue.id}:${issue.updatedAt}`, event: () => ({
      id: issue.id, identifier: issue.identifier, title: text(issue.title), state: text(record(issue.state)?.name),
      priority: text(issue.priorityLabel), assignee: text(record(issue.assignee)?.name), url: issue.url, updatedAt: issue.updatedAt,
    }) })) };
  },
};

const github: Adapter = {
  service: "github",
  config: z.object({ repo: z.string().max(140).regex(/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/).optional() }).strict(),
  tools: [],
  async poll(call, { repo }, since) {
    const page = await call({ endpoint: repo ? `/repos/${repo}/notifications` : "/notifications", query: { since: since.toISOString(), per_page: 50 } });
    return { items: list(page.items).reverse().map(item => ({ id: `${item.id}:${item.updated_at}`, event() {
      const subject = record(item.subject);
      const repository = record(item.repository);
      // The subject links to the API. Release and check links have no matching page, so they open the repository.
      const page = text(subject?.url, 1000)?.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/(issues|pulls|commits)\/(\w+)$/);
      return {
        id: item.id, reason: item.reason, subjectType: subject?.type, title: text(subject?.title), repo: repository?.full_name,
        url: page ? `https://github.com/${page[1]}/${{ issues: "issues", pulls: "pull", commits: "commit" }[page[2]!]}/${page[3]}` : repository?.html_url,
        updatedAt: item.updated_at,
      };
    } })) };
  },
};

const ADAPTERS = {
  "gmail.new_message": gmail,
  "googledrive.comment_or_change": googledrive,
  "linear.issue_updated": linear,
  "github.notification": github,
} satisfies Record<string, Adapter>;
type TriggerType = keyof typeof ADAPTERS;
export const CONNECTOR_TRIGGER_TYPES = Object.keys(ADAPTERS) as TriggerType[];

export function connectorTrigger(type: string, service: string) {
  const adapter = Object.hasOwn(ADAPTERS, type) ? ADAPTERS[type as TriggerType] : null;
  return adapter?.service === service ? adapter : null;
}

type Source = Awaited<ReturnType<typeof claimConnectorPolls>>[number];
class Unavailable extends Error {}

/** Check the account again before every poll. It can be removed, reassigned, expired or restricted at any time. */
async function pollableAccount(source: Source, { service, tools }: Adapter) {
  const name = triggerServiceName(service);
  const account = await db.query.connection.findFirst({ where: { id: source.connectionId!, organizationId: source.organizationId, provider: service } });
  const owner = source.ownerMemberId && await db.query.member.findFirst({
    where: { id: source.ownerMemberId, organizationId: source.organizationId }, columns: { id: true },
  });
  // A team trigger never reads a personal account, and a personal one reads only its owner's or the team's.
  if (!account || (source.ownerMemberId && !owner) || (account.ownerMemberId && account.ownerMemberId !== source.ownerMemberId)) {
    throw new Unavailable(`The ${name} account is no longer available.`);
  }
  if (connectionAccountStatus(account, new Date()) !== "active") throw new Unavailable(`Reconnect the ${name} account to continue.`);
  const policies = await listConnectionToolPolicies(account.id);
  if (tools.some(tool => policies.get(tool) === "off")) throw new Unavailable(`Reading is turned off for this ${name} account.`);
  return { ...account, connectedAccountId: account.connectedAccountId!, providerConfigId: account.providerConfigId! };
}

async function accountError(error: unknown, account: Awaited<ReturnType<typeof pollableAccount>>) {
  logOomolFailure(error, account.organizationId);
  const name = triggerServiceName(account.provider);
  const code = error instanceof OomolConnectorError ? error.errorCode : null;
  if (code === "credential_expired" || code === "connected_account_not_found") {
    // Only the call that moves the account to expired emails about it.
    if (await markConnectionExpired(account).catch(() => false)) {
      captureProductEvent("waka_connection_reauth_required", { orgId: account.organizationId, source: "agent" }, {
        provider_class: "catalog", reason: code === "credential_expired" ? "expired" : "revoked", scope: account.ownerMemberId ? "personal" : "team",
      });
      await notifyConnectorExpired(account.id);
    }
    return new Unavailable(`Reconnect the ${name} account to continue.`);
  }
  if (code === "scope_missing") return new Unavailable(`The ${name} account does not allow this. Reconnect it with read access.`);
  return error;
}

type Admitted = { runs: readonly { id: string }[]; payload: string };

async function pollSource(source: Source, client: OomolProjectClient, now: Date) {
  const type = source.connectorTriggerType!;
  const adapter = connectorTrigger(type, source.connectorService!);
  if (!adapter) throw new Unavailable("This trigger is no longer supported.");
  const account = await pollableAccount(source, adapter);
  const signal = AbortSignal.timeout(DEADLINE_MS);
  const call: Call = async ({ method = "GET", ...request }) => {
    try {
      const { status, data } = await client.executeProxy({
        service: adapter.service, userId: account.remoteUserId, providerConfigId: account.providerConfigId,
        connectedAccountId: account.connectedAccountId, request: { method, ...request },
      }, { signal, maxBytes: MAX_RESPONSE_BYTES });
      const body = Array.isArray(data) ? { items: data } : record(data);
      if (status >= 400 || !body) throw new Error("The provider returned an invalid response");
      return body;
    } catch (error) {
      throw await accountError(error, account);
    }
  };
  const config = adapter.config.parse(source.connectorConfig ?? {});
  const polledAt = now.toISOString();
  const state = source.connectorCursor;
  const last = time(state?.lastPolledAt);
  if (!state || now.getTime() - last > STALE_MS) {
    // Record what already exists without reporting any of it.
    const cursor = await adapter.start?.(call);
    const seenIds = cursor ? [] : (await adapter.poll(call, config, new Date(now.getTime() - OVERLAP_MS), "")).items.map(item => item.id);
    return { admitted: [], connectorCursor: { cursor, seenIds: seenIds.slice(-MAX_SEEN), initializedAt: polledAt, lastPolledAt: polledAt } };
  }
  const since = new Date(Math.max(time(state.initializedAt), last - OVERLAP_MS));
  const { items, cursor, more } = await adapter.poll(call, config, since, state.cursor ?? "");
  const seen = new Set(state.seenIds);
  const unseen = items.filter(item => !seen.has(item.id));
  const admitted: Admitted[] = [];
  let done = 0;
  let failure: unknown;
  try {
    for (const item of unseen.slice(0, MAX_EVENTS)) {
      const event = await item.event();
      if (event) {
        const payload = JSON.stringify({ provider: adapter.service, trigger: type, ...event });
        const { status, runs } = await enqueueEvent(source.organizationId, source.id, Buffer.byteLength(payload));
        // The team is at its event limit. The next poll offers the rest again.
        if (status !== 202) break;
        admitted.push({ runs, payload });
      }
      seen.add(item.id);
      done++;
    }
  } catch (error) {
    // Keep what was admitted, so those events run once and only the rest is read again.
    failure = error;
  }
  const complete = done === unseen.length;
  return { admitted, failure, connectorCursor: {
    ...state, seenIds: [...seen].slice(-MAX_SEEN), ...(complete && { cursor, ...(!more && { lastPolledAt: polledAt }) }),
  } };
}

/**
 * Poll the connected accounts that are due and send what is new through the same admission and dispatch as webhooks.
 * One failing account waits longer before its next try and never affects the others.
 */
export async function pollConnectorEventSources(to: RouteHandlerArgs["to"], now = new Date()) {
  const config = oomolProjectConfigFromEnv(process.env);
  if (!config) return;
  const client = new OomolProjectClient(config);
  const sources = await claimConnectorPolls(MAX_SOURCES, LEASE_MS, now);
  await Promise.all(sources.map(async source => {
    const { admitted, failure, connectorCursor }: Partial<Awaited<ReturnType<typeof pollSource>>> =
      await pollSource(source, client, now).catch((failure: unknown) => ({ failure }));
    // Wait about as long as the account has been failing, within limits.
    const failing = now.getTime() - (time(source.connectorCursor?.lastPolledAt) || source.createdAt.getTime());
    await finishConnectorPoll(source, {
      ...(connectorCursor && { connectorCursor }),
      lastError: !failure ? null : failure instanceof Unavailable ? failure.message
        : `Could not check ${triggerServiceName(source.connectorService)}. Waka will try again.`,
      nextPollAt: new Date(now.getTime() + (failure ? Math.min(Math.max(failing, POLL_MS), MAX_BACKOFF_MS) : POLL_MS)),
    });
    await Promise.all((admitted ?? []).map(({ runs, payload }) => dispatchEvents(to, runs, payload)));
  }));
}
