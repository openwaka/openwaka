import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";
import {
  changeEventHandler, createEventTrigger, db, eventTriggers, finishEventRun, tables,
} from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { triggerRequest } from "../../lib/api/event-triggers";
import { setSessionResolverForTests } from "../../lib/auth/session-user";
import triggers from "../tools/event_triggers";
import { CONNECTOR_TRIGGER_TYPES, connectorTrigger, pollConnectorEventSources } from "./connector-triggers";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { parseJsonValue } = requireEve("#shared/json.js");
const { SessionKey } = requireEve("#context/keys.js");
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { emptySessionView } = requireEve("#protocol/session-projection/fold.js");
const evaluate = dynamicEvaluate(triggers);
after(() => db.$client.end());

type Trigger = (typeof CONNECTOR_TRIGGER_TYPES)[number];
type Principal = Omit<ReturnType<typeof memberAuth>, "attributes"> & { attributes: Record<string, string | undefined> };
type Sent = { channel: unknown; target: { channelId?: string; threadId?: string }; prompt: string; auth: Principal };
type ProxyRequest = { service: string; endpoint: string; query: Record<string, string>; body: { variables: Record<string, unknown> }; account: string };
const MINUTE = 60_000;

/** A team with Slack, mocked connected apps and a clock. Agent sessions are recorded and settled instead of run. */
async function workspace(t: TestContext) {
  // tsx loads the channels as CommonJS. Chat SDK exposes only its import condition.
  const hook = registerHooks({
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
        return next(specifier, { ...context, conditions: [...context.conditions, "import"] });
      }
    },
  });
  t.after(() => hook.deregister());
  const w = await slackWorkspace(t);
  Object.assign(process.env, { OOMOL_PROJECT_API_KEY: "project-key", OOMOL_PROJECT_ID: "project", OOMOL_PERSONAL_API_KEY: "team-key", RESEND_API_KEY: "" });
  const requests: ProxyRequest[] = [];
  const slackCalls: { operation: string; body: URLSearchParams }[] = [];
  const api = {
    requests, slackCalls, slackScope: true,
    /** What the connected app answers. Throw a string to fail with that connector error code. */
    respond: (_request: ProxyRequest): unknown => ({}),
  };
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname.startsWith("/v1/saas/proxy/")) {
      const { request, connectedAccountId } = JSON.parse(String(init?.body));
      const call = { service: url.pathname.split("/").at(-1)!, account: connectedAccountId, ...request };
      requests.push(call);
      try {
        return Response.json({ success: true, data: { status: 200, headers: {}, data: api.respond(call) } });
      } catch (code) {
        if (typeof code !== "string") throw code;
        return Response.json({ success: false, errorCode: code, errorMessage: "token=secret-value" }, { status: 400 });
      }
    }
    const operation = url.pathname.split("/").at(-1)!;
    if (url.hostname !== "slack.com" || !["conversations.open", "chat.postMessage"].includes(operation)) return fetch(input, init);
    const raw = String(init?.body);
    slackCalls.push({ operation, body: new URLSearchParams(raw.startsWith("{") ? JSON.parse(raw) : raw) });
    if (operation === "conversations.open" && !api.slackScope) return Response.json({ ok: false, error: "missing_scope" });
    return Response.json({ ok: true, channel: operation === "conversations.open" ? { id: "DCREATOR" } : "DCREATOR", ts: "1.1", message: {} });
  });

  const sent: Sent[] = [];
  let settleRuns = true;
  const to = ((channel: unknown, target: Sent["target"]) => ({
    async send(prompt: string, { auth }: { auth: Principal }) {
      sent.push({ channel, target, prompt, auth });
      if (settleRuns) await finishEventRun(String(auth.attributes.eventRunId), "completed");
    },
  })) as unknown as RouteHandlerArgs["to"];
  const actor = { organizationId: w.orgId, userId: w.userId };
  let now = Date.now();
  const clock = {
    get now() { return new Date(now); },
    at: (minutes: number) => new Date(now + minutes * MINUTE).toISOString(),
  };
  /** Move the clock forward, run one tick, and return the events that reached a handler. */
  async function poll(minutes = 1) {
    now += minutes * MINUTE;
    const before = sent.length;
    await pollConnectorEventSources(to, new Date(now));
    // Events of one poll run side by side, so sort them for comparison.
    return sent.slice(before).map(({ prompt }) => JSON.parse(JSON.parse(prompt.match(/<untrusted-event-payload>\n(.*)\n/)![1])))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  async function connect(provider: string, ownerMemberId: string | null = null, fields: Partial<typeof tables.connection.$inferInsert> = {}) {
    const [row] = await db.insert(tables.connection).values({
      organizationId: w.orgId, provider, accountLabel: "Main " + randomUUID().slice(0, 8), ownerMemberId, connectedByUserId: w.userId,
      connectedAccountId: "ca-" + randomUUID(), providerConfigId: "pc", remoteUserId: "remote", remoteProjectId: "project", status: "active", ...fields,
    }).returning();
    return row;
  }
  const listen = (connectionId: string, triggerType: Trigger, config: Record<string, string> = {}, deliveryChannel: "web" | "slack_dm" = "web") =>
    createEventTrigger(actor, { kind: "connector_trigger", name: "Account", connectionId, triggerType, config },
      { title: "Watch", instruction: "Report what matters.", deliveryChannel });
  const source = async (id: string) => (await db.query.eventSource.findFirst({ where: { id } }))!;
  return { ...w, actor, api, sent, clock, poll, connect, listen, source, to, keepRunning: () => { settleRuns = false; } };
}

test("Gmail starts from the present, reports each new email once and skips drafts and sent mail", async t => {
  const { api, clock, poll, connect, listen, source } = await workspace(t);
  const account = await connect("gmail");
  const { sourceId } = await listen(account.id, "gmail.new_message", { query: "from:boss" });
  let inbox = ["old-2", "old-1"];
  const labels: Record<string, string[]> = { draft: ["DRAFT"], sent: ["SENT"], self: ["SENT", "INBOX"] };
  api.respond = ({ endpoint }) => {
    if (endpoint === "/users/me/messages") return { messages: inbox.map(id => ({ id, threadId: "t" })) };
    const id = endpoint.split("/").at(-1)!;
    return { id, threadId: "t-" + id, snippet: "Hello", labelIds: labels[id] ?? ["INBOX"], payload: { headers: [
      { name: "From", value: "Boss <boss@example.test>" }, { name: "SUBJECT", value: "Report" }, { name: "Date", value: "Tue" },
    ] } };
  };
  assert.deepEqual(await poll(), []);
  assert.deepEqual((await source(sourceId)).connectorCursor?.seenIds, ["old-1", "old-2"]);
  assert.equal(api.requests.length, 1, "the backlog is recorded without being read");
  assert.match(api.requests[0].query.q, /^\(from:boss\) after:\d+$/);
  assert.equal(api.requests[0].account, account.connectedAccountId);

  inbox = ["self", "sent", "draft", "new-2", "new-1", ...inbox];
  const events = await poll();
  assert.deepEqual(events.map(event => event.id), ["new-1", "new-2", "self"]);
  assert.deepEqual(events[0], {
    provider: "gmail", trigger: "gmail.new_message", id: "new-1", threadId: "t-new-1", from: "Boss <boss@example.test>",
    subject: "Report", snippet: "Hello", date: "Tue",
  });
  const reads = api.requests.length;
  assert.deepEqual(await poll(), []);
  assert.equal(api.requests.length, reads + 1, "drafts and sent mail are not read again");
  const { lastError, nextPollAt } = await source(sourceId);
  assert.deepEqual([lastError, nextPollAt?.toISOString()], [null, clock.at(1)]);
});

test("a burst is spread over polls, and the seen list stays bounded", async t => {
  const { api, poll, connect, listen, source } = await workspace(t);
  const { sourceId } = await listen((await connect("gmail")).id, "gmail.new_message");
  let inbox = Array.from({ length: 100 }, (_, i) => `old-${i}`);
  api.respond = ({ endpoint }) => endpoint === "/users/me/messages" ? { messages: inbox.map(id => ({ id })) } : { id: endpoint.split("/").at(-1) };
  await poll();
  inbox = Array.from({ length: 25 }, (_, i) => `new-${i}`);
  const first = await poll();
  const second = await poll();
  assert.deepEqual([first.length, second.length], [20, 5]);
  assert.equal(new Set([...first, ...second].map(event => event.id)).size, 25);
  for (let round = 0; round < 6; round++) {
    inbox = Array.from({ length: 20 }, (_, i) => `round-${round}-${i}`);
    assert.equal((await poll()).length, 20);
  }
  assert.equal((await source(sourceId)).connectorCursor?.seenIds?.length, 200);
});

test("events over the team limit and after a read error wait for the next poll without repeating", async t => {
  const { api, poll, connect, listen, source } = await workspace(t);
  const { sourceId } = await listen((await connect("gmail")).id, "gmail.new_message");
  let inbox: string[] = [];
  let broken = "";
  api.respond = ({ endpoint }) => {
    if (endpoint === "/users/me/messages") return { messages: inbox.map(id => ({ id })) };
    if (endpoint.endsWith(broken)) throw "upstream_error";
    return { id: endpoint.split("/").at(-1) };
  };
  await poll();
  inbox = ["c", "b", "a"];
  broken = "/b";
  assert.deepEqual((await poll()).map(event => event.id), ["a"], "what was admitted before the error still runs");
  assert.equal((await source(sourceId)).lastError, "Could not check Gmail. Waka will try again.");
  broken = "none";
  // One event is left of the source's 240 per minute.
  await db.update(tables.chatStateCache).set({ value: JSON.stringify(Array(239).fill(Date.now())) }).where(eq(tables.chatStateCache.cacheKey, sourceId));
  assert.deepEqual((await poll()).map(event => event.id), ["b"]);
  assert.equal((await source(sourceId)).lastError, null);
  await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.cacheKey, sourceId));
  assert.deepEqual((await poll()).map(event => event.id), ["c"]);
  assert.deepEqual(await poll(), []);
});

test("Google Drive reports edits, shares, comments and replies in the change list", async t => {
  const { api, clock, poll, connect, listen, source } = await workspace(t);
  const { sourceId } = await listen((await connect("googledrive")).id, "googledrive.comment_or_change");
  const file = { id: "file-000001", name: "Plan", mimeType: "application/vnd.google-apps.document", webViewLink: "https://docs.test/1", modifiedTime: clock.at(-600) };
  let changes: unknown[] = [{ fileId: file.id, file }];
  let comments: unknown[] = [];
  let nextPage = false;
  api.respond = ({ endpoint, query }) => {
    if (endpoint === "/drive/v3/changes/startPageToken") return { startPageToken: "100" };
    if (endpoint === "/drive/v3/changes") return { changes, ...(nextPage ? { nextPageToken: query.pageToken + "+" } : { newStartPageToken: "200" }) };
    if (endpoint.endsWith("/comments")) return { comments };
    throw new Error("Unexpected call: " + endpoint);
  };
  assert.deepEqual(await poll(), []);
  assert.deepEqual(api.requests.map(call => call.endpoint), ["/drive/v3/changes/startPageToken"]);
  assert.equal((await source(sourceId)).connectorCursor?.cursor, "100");

  // Opening an old file lists it as changed too. Its old comments are not news either.
  comments = [{ id: "c0", content: "Old", createdTime: clock.at(-600), replies: [] }];
  assert.deepEqual(await poll(), []);
  assert.deepEqual([api.requests[1].query.pageToken, (await source(sourceId)).connectorCursor?.cursor], ["100", "200"]);

  const modifiedTime = clock.at(1);
  changes = [
    { file: { ...file, modifiedTime, lastModifyingUser: { displayName: "Ana", me: false } } },
    { file: { ...file, id: "folder-0001", mimeType: "application/vnd.google-apps.folder" } }, { file: { ...file, id: "trashed-001", trashed: true } },
  ];
  comments = [{
    id: "c1", content: "@waka please check", createdTime: clock.at(1), author: { displayName: "Ana", me: false }, quotedFileContent: { value: "Budget" },
    replies: [{ id: "r1", content: "Done", createdTime: clock.at(1), author: { displayName: "Waka", me: true } }, { id: "r2", createdTime: clock.at(1) }],
  }];
  const base = { provider: "googledrive", trigger: "googledrive.comment_or_change", fileId: file.id, fileName: "Plan", webViewLink: "https://docs.test/1" };
  const comment = { ...base, eventKind: "comment", commentId: "c1", quotedText: "Budget", modifiedTime };
  assert.deepEqual(await poll(), [
    { ...base, eventKind: "change", author: "Ana", byConnectedAccount: false, modifiedTime },
    { ...comment, author: "Ana", byConnectedAccount: false, content: "@waka please check" },
    { ...comment, author: "Waka", byConnectedAccount: true, content: "Done" },
  ]);
  assert.deepEqual(await poll(), [], "the same change and comments are not reported twice");

  // While Drive still has pages, the time window stays open for them.
  const { lastPolledAt } = (await source(sourceId)).connectorCursor!;
  nextPage = true;
  await poll();
  assert.deepEqual([(await source(sourceId)).connectorCursor?.cursor, (await source(sourceId)).connectorCursor?.lastPolledAt], ["200+", lastPolledAt]);
});

test("a pinned Google Drive file reports comments even when Drive lists no change", async t => {
  const { api, clock, poll, connect, listen } = await workspace(t);
  await listen((await connect("googledrive")).id, "googledrive.comment_or_change", { fileId: "pinned-0001" });
  api.respond = ({ endpoint }) => {
    if (endpoint === "/drive/v3/changes/startPageToken") return { startPageToken: "1" };
    if (endpoint === "/drive/v3/changes") return { newStartPageToken: "1", changes: [{ file: { id: "other-00001", modifiedTime: clock.at(0) } }] };
    if (endpoint === "/drive/v3/files/pinned-0001") return { id: "pinned-0001", name: "Brief", modifiedTime: clock.at(-600) };
    assert.equal(endpoint, "/drive/v3/files/pinned-0001/comments");
    return { comments: [{ id: "c1", content: "Please review", createdTime: clock.at(0) }] };
  };
  assert.deepEqual(await poll(), []);
  assert.deepEqual((await poll()).map(event => [event.eventKind, event.fileName, event.content]), [["comment", "Brief", "Please review"]]);
  assert.deepEqual(await poll(), []);
});

test("Google Drive eventKind filters out edits for comment-only sources and skips comment reads for change-only sources", async t => {
  const { api, clock, poll, connect, listen } = await workspace(t);
  const account = await connect("googledrive");
  await listen(account.id, "googledrive.comment_or_change", { fileId: "doc-0000001", eventKind: "comment" });
  await listen(account.id, "googledrive.comment_or_change", { fileId: "doc-0000002", eventKind: "change" });
  let commentCalls: string[] = [];
  api.respond = ({ endpoint }) => {
    if (endpoint === "/drive/v3/changes/startPageToken") return { startPageToken: "1" };
    if (endpoint === "/drive/v3/changes") {
      return {
        newStartPageToken: "2",
        changes: [
          { file: { id: "doc-0000001", name: "Pricing", mimeType: "application/vnd.google-apps.document", modifiedTime: clock.at(1), lastModifyingUser: { displayName: "Ana", me: false } } },
          { file: { id: "doc-0000002", name: "Roadmap", mimeType: "application/vnd.google-apps.document", modifiedTime: clock.at(1), lastModifyingUser: { displayName: "Ana", me: false } } },
        ],
      };
    }
    if (endpoint.endsWith("/comments")) {
      commentCalls.push(endpoint);
      return { comments: [{ id: "c1", content: "@me check row 4", createdTime: clock.at(1), author: { displayName: "Ana", me: false } }] };
    }
    throw new Error("Unexpected call: " + endpoint);
  };
  assert.deepEqual(await poll(), []);
  commentCalls = [];
  const events = await poll();
  assert.deepEqual(events.map(e => ({ fileId: e.fileId, eventKind: e.eventKind })), [
    { fileId: "doc-0000001", eventKind: "comment" },
    { fileId: "doc-0000002", eventKind: "change" },
  ]);
  assert.deepEqual(commentCalls, ["/drive/v3/files/doc-0000001/comments"]);
});

test("Linear reports each update of an issue, and GitHub each notification with a page link", async t => {
  const { api, clock, poll, connect, listen } = await workspace(t);
  await listen((await connect("linear")).id, "linear.issue_updated", { teamKey: "ENG" });
  await listen((await connect("github")).id, "github.notification", { repo: "acme/shop" });
  const issue = (updatedAt: string) => ({
    id: "i1", identifier: "ENG-1", title: "Fix checkout", url: "https://linear.test/ENG-1", updatedAt, priorityLabel: "High", state: { name: "Todo" }, assignee: null,
  });
  const notice = (id: string, url: string | null) => ({
    id, reason: "mention", updated_at: clock.at(0), subject: { type: "PullRequest", title: "Ship", url }, repository: { full_name: "acme/shop", html_url: "https://github.com/acme/shop" },
  });
  let issues = [issue(clock.at(0))];
  let notices = [notice("1", null)];
  api.respond = ({ service }) => service === "linear" ? { data: { issues: { nodes: issues } } } : notices;
  assert.deepEqual(await poll(), []);
  const linear = api.requests.find(call => call.service === "linear")!;
  const github = api.requests.find(call => call.service === "github")!;
  assert.deepEqual([linear.endpoint, github.endpoint], ["/graphql", "/repos/acme/shop/notifications"]);
  assert.deepEqual((linear.body.variables.filter as { team: unknown }).team, { key: { eq: "ENG" } });

  const updatedAt = clock.at(1);
  issues = [issue(updatedAt)];
  notices = [notice("3", "https://api.github.com/repos/acme/shop/releases/9"), notice("2", "https://api.github.com/repos/acme/shop/pulls/7"), ...notices];
  const events = await poll();
  assert.deepEqual(events.filter(event => event.provider === "linear"), [{
    provider: "linear", trigger: "linear.issue_updated", id: "i1", identifier: "ENG-1", title: "Fix checkout", state: "Todo", priority: "High",
    assignee: null, url: "https://linear.test/ENG-1", updatedAt,
  }]);
  const github2 = { provider: "github", trigger: "github.notification", reason: "mention", subjectType: "PullRequest", title: "Ship", repo: "acme/shop" };
  assert.deepEqual(events.filter(event => event.provider === "github").map(({ updatedAt: _, ...event }) => event), [
    { ...github2, id: "2", url: "https://github.com/acme/shop/pull/7" }, { ...github2, id: "3", url: "https://github.com/acme/shop" },
  ]);
  assert.deepEqual(await poll(), []);
});

test("every adapter is registered under its service and refuses unknown filters", () => {
  for (const type of CONNECTOR_TRIGGER_TYPES) {
    const adapter = connectorTrigger(type, type.split(".")[0]);
    assert.ok(adapter, type);
    assert.equal(adapter.config.safeParse({ other: "x" }).success, false);
    assert.equal(connectorTrigger(type, "slack"), null);
  }
  assert.equal(connectorTrigger("toString", "gmail"), null);
  for (const repo of ["acme", "acme/..", "acme/shop/../..", "acme/shop?x"]) {
    assert.equal(connectorTrigger("github.notification", "github")!.config.safeParse({ repo }).success, false, repo);
  }
});

test("personal account triggers stay with their owner and team ones are shared", async t => {
  const { actor, orgId, memberId, api, sent, poll, connect, listen } = await workspace(t);
  const adminId = await makeTestUser();
  t.after(() => dropTestUsers([adminId]));
  await makeTestMember(orgId, adminId);
  const adminMemberId = `m-${orgId}-${adminId}`;
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, adminMemberId));
  const admin = { organizationId: orgId, userId: adminId };
  const personal = await connect("gmail", memberId);
  const team = await connect("gmail");
  const own = await listen(personal.id, "gmail.new_message");
  const shared = await listen(team.id, "gmail.new_message");
  const other = await connect("gmail", adminMemberId);
  await assert.rejects(listen(other.id, "gmail.new_message"), /Connect or reconnect the account/);

  const mine = await eventTriggers(actor);
  assert.deepEqual(new Map(mine.items.map(item => [item.id, [item.visibility, item.source.personal]])), new Map([
    [own.handlerId, ["personal", true]], [shared.handlerId, ["org", false]],
  ]));
  const theirs = await eventTriggers(admin);
  assert.deepEqual([theirs.items.map(item => item.id), theirs.sources.map(item => item.id)], [[shared.handlerId], [shared.sourceId]]);
  assert.equal(await changeEventHandler(admin, own.handlerId, "delete"), null);

  // The session of a personal trigger acts for its owner. A team one has no personal scope.
  let id = "a";
  api.respond = ({ endpoint }) => endpoint === "/users/me/messages" ? { messages: [{ id }] } : { id };
  await poll();
  id = "b";
  assert.equal((await poll()).length, 2);
  assert.deepEqual(new Set(sent.map(({ auth }) => [auth.attributes.scheduledVisibility, auth.attributes.userId ?? null, auth.attributes.scheduledRecipientMemberId].join())),
    new Set([["personal", actor.userId, memberId].join(), ["org", null, memberId].join()]));

  // A personal account that became unavailable to the source is refused, even though it is still connected.
  await db.update(tables.connection).set({ ownerMemberId: adminMemberId }).where(eq(tables.connection.id, personal.id));
  id = "c";
  assert.equal((await poll()).length, 1);
  assert.equal((await db.query.eventSource.findFirst({ where: { id: own.sourceId } }))?.lastError, "The Gmail account is no longer available.");
});

test("an expired account pauses its own source, tells its owner once and recovers after reconnecting", async t => {
  const { api, clock, poll, connect, listen, source } = await workspace(t);
  const gmail = await connect("gmail");
  const expiring = await listen(gmail.id, "gmail.new_message");
  const healthy = await listen((await connect("github")).id, "github.notification");
  let failing: string | null = null;
  let message = "a";
  api.respond = ({ service, endpoint }) => {
    if (service === "github") return [];
    if (failing) throw failing;
    return endpoint === "/users/me/messages" ? { messages: [{ id: message }] } : { id: message };
  };
  await poll();
  const events = captureProductEvents(t);
  failing = "credential_expired";
  await poll();
  const event = await events.next();
  assert.deepEqual([event.event, ownProperties(event).provider_class, ownProperties(event).reason, ownProperties(event).scope],
    ["waka_connection_reauth_required", "catalog", "expired", "team"]);
  assert.equal((await db.query.connection.findFirst({ where: { id: gmail.id } }))?.status, "expired");
  const failed = await source(expiring.sourceId);
  assert.deepEqual([failed.status, failed.lastError], ["active", "Reconnect the Gmail account to continue."]);
  assert.equal((await source(healthy.sourceId)).lastError, null);

  // An expired account is not called again. The wait grows up to 15 minutes.
  const calls = api.requests.filter(call => call.service === "gmail").length;
  await poll(20);
  assert.equal(api.requests.filter(call => call.service === "gmail").length, calls);
  assert.equal((await source(expiring.sourceId)).nextPollAt?.toISOString(), clock.at(15));
  await events.none();

  failing = null;
  message = "b";
  await db.update(tables.connection).set({ status: "active" }).where(eq(tables.connection.id, gmail.id));
  assert.deepEqual((await poll(15)).map(item => item.id), ["b"], "what arrived during the outage is reported");
  assert.equal((await source(expiring.sourceId)).lastError, null);

  // After more than a day, old events are not worth reporting.
  message = "c";
  assert.deepEqual(await poll(26 * 60), []);
  message = "d";
  assert.deepEqual((await poll()).map(item => item.id), ["d"]);

  // An unexpected failure keeps provider text out of the stored error.
  failing = "upstream_error";
  await poll();
  assert.equal((await source(expiring.sourceId)).lastError, "Could not check Gmail. Waka will try again.");
  failing = "scope_missing";
  await poll(2);
  assert.match((await source(expiring.sourceId)).lastError!, /does not allow this/);

  await db.insert(tables.connectionToolPolicy).values({ connectionId: gmail.id, actionId: "gmail.fetch_emails", mode: "off" });
  failing = null;
  await poll(15);
  assert.equal((await source(expiring.sourceId)).lastError, "Reading is turned off for this Gmail account.");
});

test("concurrent ticks poll a source once, and nothing is polled while paused or replayed on resume", async t => {
  const { actor, api, clock, connect, listen, poll, source, to } = await workspace(t);
  const { sourceId, handlerId } = await listen((await connect("gmail")).id, "gmail.new_message");
  let message = "a";
  api.respond = ({ endpoint }) => endpoint === "/users/me/messages" ? { messages: [{ id: message }] } : { id: message };
  const at = new Date(clock.now.getTime() + 1000);
  await Promise.all(Array.from({ length: 5 }, () => pollConnectorEventSources(to, at)));
  assert.equal(api.requests.length, 1);

  await changeEventHandler(actor, handlerId, { status: "paused" });
  message = "while-paused";
  await poll(5);
  assert.equal(api.requests.length, 1);
  assert.equal((await source(sourceId)).connectorCursor, null);
  await changeEventHandler(actor, handlerId, { status: "active" });
  assert.deepEqual(await poll(), []);
  message = "b";
  assert.deepEqual((await poll()).map(event => event.id), ["b"]);
});

test("deleting the account, or its owner leaving, deletes the trigger and its handlers", async t => {
  const { memberId, connect, listen, source } = await workspace(t);
  const team = await connect("gmail");
  const first = await listen(team.id, "gmail.new_message");
  await db.delete(tables.connection).where(eq(tables.connection.id, team.id));
  assert.equal(await source(first.sourceId), undefined);
  assert.equal(await db.query.eventHandler.findFirst({ where: { id: first.handlerId } }), undefined);
  const second = await listen((await connect("gmail", memberId)).id, "gmail.new_message");
  await db.delete(tables.member).where(eq(tables.member.id, memberId));
  assert.equal(await source(second.sourceId), undefined);
});

test("chat tools create, list and change connector triggers with JSON output", async t => {
  const w = await workspace(t);
  const { actor, memberId, connect } = w;
  const context = (channel?: string) => channel ? w.makeContext(channel) : { session: { auth: { current: memberAuth("waka-web", w) } } };
  const ctx = context();
  const tools = await evaluate(ctx);
  const { create_event_trigger: create, list_event_triggers: list, manage_event_trigger: manage } = tools;
  const input = {
    kind: "connector_trigger", service: "googledrive", triggerType: "googledrive.comment_or_change", config: { fileId: "pinned-0001" },
    title: "Mentions", instruction: "Tell me who mentioned me.", deliveryChannel: "slack_dm",
  };
  const ask = async (change: object = {}, call: object = ctx) => create.approval.request({ ...call, toolInput: { ...input, ...change } });
  const denied = async (change: object, reason: RegExp, call?: object) => {
    const answer = await ask(change, call);
    assert.equal(answer.type, "denied", JSON.stringify(change));
    assert.match(answer.reason, reason);
  };
  await denied({}, /Connect Google Drive first/);
  const personal = await connect("googledrive", memberId, { accountLabel: "Mine" });
  assert.equal(await ask(), "user-approval");
  await denied({}, /use a private chat for a personal account/, context("CPUBLIC"));
  await denied({ config: { fileId: "../x" } }, /does not fit/);
  await denied({ triggerType: "gmail.new_message" }, /triggerType and its service/);
  await connect("googledrive", null, { accountLabel: "Team" });
  await denied({}, /Choose one account by name: \["/);
  await denied({ accountName: "Nobody" }, /Choose one account by name/);
  assert.equal(await ask({ accountName: "mine" }), "user-approval");
  const prompt = create.approval.prompt({ input: { ...input, accountName: "Mine" } });
  assert.equal(prompt, "Create an event handler?\nMentions\nGoogle Drive · Mine · file comments and changes · pinned-0001\nTell me who mentioned me.\nResults go to your Slack DM");

  const approved = { ...ctx, approval: { decision: "approve" } };
  await assert.rejects(create.execute({ ...input, accountName: "Mine" }, ctx), /Approval/);
  const created = await create.execute({ ...input, accountName: "Mine" }, approved);
  parseJsonValue(created);
  assert.equal("setupUrl" in created, false);
  await w.poll();
  const listed = await list.execute({}, ctx);
  parseJsonValue(listed);
  const [item] = listed.items;
  assert.deepEqual([item.deliveryChannel, item.visibility, item.source.kind, item.source.connectorService, item.source.connectorTriggerType, item.source.connectorConfig, item.source.name],
    ["slack_dm", "personal", "connector_trigger", "googledrive", "googledrive.comment_or_change", { fileId: "pinned-0001" }, "Mine"]);
  assert.match(item.source.lastError, /Could not check Google Drive/);
  assert.doesNotMatch(JSON.stringify(listed), new RegExp(personal.connectedAccountId!));
  const shared = await (await evaluate(context("CPUBLIC"))).list_event_triggers.execute({}, context("CPUBLIC"));
  assert.deepEqual([shared.items, shared.sources], [[], []]);

  parseJsonValue(await manage.execute({ action: "pause", handlerId: created.handlerId }, ctx));
  const reused = await create.execute({ ...input, sourceId: created.sourceId, title: "Second" }, approved);
  parseJsonValue(reused);
  assert.equal(reused.sourceId, created.sourceId);
  parseJsonValue(await manage.execute({ action: "delete", handlerId: created.handlerId }, approved));

  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, actor.organizationId));
  await denied({ accountName: "Mine" }, /Slack is not connected/);
  await assert.rejects(create.execute({ ...input, accountName: "Mine" }, approved), /Slack is not connected/);
  assert.equal(await ask({ accountName: "Mine", deliveryChannel: "web" }), "user-approval");
});

test("the console API saves the delivery choice and reports whether Slack is connected", async t => {
  const { actor, connect, listen } = await workspace(t);
  setSessionResolverForTests(async () => actor.userId);
  t.after(() => setSessionResolverForTests());
  const call = async (method: string, body?: object) => {
    const res = await triggerRequest(new Request("https://example.test/", { method, body: body && JSON.stringify(body) }),
      { params: Promise.resolve({ orgId: actor.organizationId }) });
    return { status: res.status, body: await res.json() };
  };
  await listen((await connect("linear")).id, "linear.issue_updated");
  const base = { name: "Store", title: "Orders", instruction: "Report." };
  assert.equal((await call("POST", { ...base, deliveryChannel: "slack_dm" })).status, 201);
  assert.equal((await call("POST", { ...base, title: "Default" })).status, 201);
  assert.equal((await call("POST", { ...base, deliveryChannel: "email" })).status, 400);
  const { items, slackConnected } = (await call("GET")).body;
  assert.equal(slackConnected, true);
  type Item = { title: string; deliveryChannel: string; source: { connectorService: string | null } };
  assert.deepEqual(new Map(items.map((item: Item) => [item.title, [item.deliveryChannel, item.source.connectorService]])),
    new Map([["Watch", ["web", "linear"]], ["Orders", ["slack_dm", null]], ["Default", ["web", null]]]));
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, actor.organizationId));
  assert.equal((await call("GET")).body.slackConnected, false);
  assert.equal((await call("POST", { ...base, title: "No Slack", deliveryChannel: "slack_dm" })).status, 400);
});

test("an agent handler replies in its creator's own Slack DM with the right isolation", async t => {
  const w = await workspace(t);
  const { api, memberId, userId, orgId, sent, poll, connect, listen } = w;
  const slack = (await import("../channels/slack")).default;
  let message = "a";
  api.respond = ({ endpoint }) => endpoint === "/users/me/messages" ? { messages: [{ id: message }] } : { id: message };
  const { handlerId } = await listen((await connect("gmail", memberId)).id, "gmail.new_message", {}, "slack_dm");
  await poll();
  w.keepRunning();
  message = "b";
  assert.equal((await poll()).length, 1);
  const [{ channel, target, auth }] = sent;
  assert.equal(channel, slack);
  assert.deepEqual(target, { channelId: "DCREATOR" });
  assert.deepEqual(api.slackCalls.map(call => [call.operation, call.body.get("users")]), [["conversations.open", "USENDER"]]);
  const { eventRunId, scheduledSegmentId, scheduledChatId, ...attributes } = auth.attributes;
  assert.deepEqual([auth.authenticator, attributes.scheduledPlatform, attributes.scheduledVisibility, attributes.userId, attributes.threadId],
    ["waka-slack", "slack", "personal", userId, "DCREATOR"]);
  const chat = await db.query.chat.findFirst({ where: { id: String(scheduledChatId) } });
  assert.deepEqual([chat?.organizationId, chat?.platform, chat?.chatType, chat?.channelId, chat?.threadRootId], [orgId, "slack", "p2p", "DCREATOR", memberId]);

  // The channel posts the reply under the handler's title and settles the run.
  const run = async () => (await db.query.eventHandlerRun.findFirst({ where: { id: String(eventRunId) } }))!;
  assert.equal((await run()).status, "running");
  const session = { id: randomUUID(), auth: { current: auth, initiator: auth }, turn: { id: String(attributes.scheduledTurnId) } };
  const container = new ContextContainer();
  container.set(SessionKey, session);
  const posts: unknown[] = [];
  const thread = { post: async (body: unknown) => { posts.push(body); return { id: "posted" }; }, startTyping: async () => {} };
  const context = {
    state: { channelId: "DCREATOR", threadTs: "1.1", installationTeamId: attributes.slackTeamId, postedInThread: true },
    session, view: emptySessionView(), thread, slack: { channelId: "DCREATOR", threadTs: "1.1", teamId: attributes.slackTeamId },
  };
  const adapter = Reflect.get(slack, "adapter");
  const complete = () => contextStorage.run(container, () => adapter["content.completed"]({
    type: "content.completed", data: { partId: randomUUID(), kind: "text", phase: "reply", value: "One new email." }, scope: { turnId: session.turn.id },
  }, context));
  await complete();
  assert.deepEqual(posts, ["**Event handler “Watch”**\n\nOne new email."]);
  await contextStorage.run(container, () => adapter["turn.settled"]({ type: "turn.settled", data: { turnId: session.turn.id, outcome: "completed" } }, context));
  assert.deepEqual([(await run()).status, (await run()).errorMessage], ["completed", null]);
  // A run that was already settled posts nothing more.
  await complete();
  assert.equal(posts.length, 1);
  assert.equal((await db.query.message.findFirst({ where: { id: String(scheduledSegmentId) } }))?.status, "done");

  const state = async () => (await eventTriggers(w.actor)).items.find(item => item.id === handlerId)!;
  assert.equal((await state()).consecutiveFailures, 0);
  // Someone else's DM is never a fallback: the creator must still be a verified member of the workspace.
  for (const [index, breakSlack] of [
    () => db.update(tables.user).set({ email: "nobody@example.test" }).where(eq(tables.user.id, userId)),
    () => db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, orgId)),
  ].entries()) {
    await breakSlack();
    message = "broken-" + index;
    assert.deepEqual(await poll(), []);
    assert.deepEqual([(await state()).lastError, (await state()).consecutiveFailures], ["Slack DM delivery unavailable.", index + 1]);
  }
  assert.deepEqual(api.slackCalls.length, 1);
});

test("without the scope to open DMs, an agent handler uses the creator's known DM or opens it with the heading", async t => {
  const w = await workspace(t);
  const { api, memberId, sent, poll, connect, listen, room } = w;
  api.slackScope = false;
  let message = "a";
  api.respond = ({ endpoint }) => endpoint === "/users/me/messages" ? { messages: [{ id: message }] } : { id: message };
  await listen((await connect("gmail")).id, "gmail.new_message", {}, "slack_dm");
  await poll();
  message = "b";
  await poll();
  const posts = () => api.slackCalls.filter(call => call.operation === "chat.postMessage").map(call => [call.body.get("channel"), call.body.get("markdown_text")]);
  assert.deepEqual(posts(), [["USENDER", "**Event handler “Watch”**"]]);
  assert.deepEqual(sent.at(-1)?.target, { channelId: "DCREATOR" });
  assert.equal(sent.at(-1)?.auth.attributes.userId, undefined, "a team trigger gets no personal scope in a DM either");

  // The DM is known now, so nothing extra is posted. A DM that belongs to someone else is not used.
  message = "c";
  await poll();
  assert.deepEqual([posts().length, sent.length], [1, 2]);
  assert.equal(await db.$count(tables.chat, eq(tables.chat.threadRootId, memberId)) > 0, true);
  room.peer = "USOMEONE";
  message = "d";
  await poll();
  assert.equal(posts().length, 2);
});
