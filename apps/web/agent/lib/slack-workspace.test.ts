import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";

import { invalidateSlackConnections } from "../../lib/slack-connection";
import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import historyTools from "../tools/slack_channel_history";
import channelTools from "../tools/slack_channels";
import dmTools from "../tools/slack_dm";
import { reasonCopy } from "./connector-approval-copy";
import { scriptedDecisions } from "./decision-fixture";
import { readSlackChannelFile } from "./slack-channel-history";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { openSlackRelays } from "./slack-proactive-cache";
import { slackWorkspace } from "./slack-room-fixture";
import { readWakaSlackPost } from "./slack-thread-cache";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
after(() => db.$client.end());

async function setup(t: TestContext, source = "CROOM") {
  // Fixtures share one fake token. Isolate the outbound token-to-installation lookup.
  invalidateSlackConnections();
  const workspace = await slackWorkspace(t);
  const ctx = workspace.makeContext(source);
  const team = ctx.channel.metadata.teamId;
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = workspace.orgId;
  const channels = [
    { id: "CPUBLIC", name: "sales" }, { id: "CLEFT", name: "left", is_member: false },
    { id: "CSECRET", name: "plan", is_private: true }, { id: "GOTHER", name: "hidden", is_private: true },
    { id: "CERROR", name: "errors", is_private: true }, { id: "CSHARED", name: "partners", is_shared: true },
    { id: "CGROUP", name: "group", is_mpim: true }, { id: "CUNKNOWN", name: "unknown", is_private: true },
  ].map(ch => ({ is_channel: true, is_private: false, is_shared: false, is_member: true, ...ch }));
  const joined = new Set(["CSECRET", "CSHARED"]);
  const recipient = { id: "UTARGET", name: "alex", team_id: team, is_restricted: false,
    profile: { display_name: "Alice", real_name: "Alice Chen", email: "alice@example.test" } };
  const users = new Map<string, Record<string, unknown>>([[recipient.id, recipient]]);
  const file = { id: "FREPORT", name: "report.txt", groups: ["CSECRET"], url_private: "https://files.slack.com/report" };
  const ts = (Date.now() / 1000).toFixed(6);
  const directory = { has_more: false };
  const calls: { op: string; fields: Record<string, string> }[] = [];
  const previous = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const op = String(input).split("/").at(-1)!;
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body)));
    calls.push({ op, fields });
    const ok = (data: object) => Response.json({ ok: true, ...data });
    const id = fields.channel;
    // A source listed above answers as that channel. Any other source comes from the room fixture.
    const listed = id !== source || channels.some(c => c.id === id);
    if (op === "auth.test") return ok({ team_id: team, url: "https://example.slack.com/" });
    if (op === "conversations.list") return ok({ channels: [...channels, { id: "CBAD", name: "unclassified", is_member: true }] });
    if (op === "conversations.info" && listed) {
      const channel = channels.find(c => c.id === id);
      return channel ? ok({ channel: id === "CUNKNOWN" ? { id, is_member: true } : channel }) : Response.json({ ok: false });
    }
    if (op === "conversations.members" && listed) {
      if (id === "CERROR") return new Response("", { status: 429 });
      return ok({ members: ["UBOT", ...(joined.has(id) ? ["USENDER"] : [])] });
    }
    if (op === "conversations.history" || op === "conversations.replies") return ok({ messages: [{ ts: "1699999990.000001", text: "Sales report" }] });
    if (op === "files.info") return ok({ file });
    if (op === "report") return new Response("data");
    if (op === "users.list") return ok({ ...directory, members: [
      ...users.values(), { id: "ULISTENER", team_id: team, is_restricted: workspace.room.guest },
    ] });
    if (op === "users.info") return ok({ user: fields.user === "USENDER" ? {
      id: "USENDER", team_id: team, is_restricted: false, name: "member", profile: { email: workspace.userId + "@example.test" },
    } : users.get(fields.user) });
    if (op === "chat.postMessage") return ok({ channel: "DRESULT", ts });
    return previous(input, init);
  });
  const all = (op: string) => calls.filter(c => c.op === op).map(c => c.fields);
  const tools = async () => ({
    ...await dynamicEvaluate(historyTools)(ctx), ...await dynamicEvaluate(channelTools)(ctx), ...await dynamicEvaluate(dmTools)(ctx),
  });
  // The person asked for nothing yet, so every message shows a card.
  scriptedDecisions(t, workspace.userId);
  return { ...workspace, ctx, team, tools, all, ts, directoryStatus: directory, channels, joined, recipient, users, file };
}

test("discovery counts only visible channels and omits failed membership checks", async t => {
  const f = await setup(t, "DDM");
  const { list_slack_channels: list } = await f.tools();
  assert.equal(list.availableInSubagents, false);
  const visible = await list.execute({}, f.ctx);
  assert.deepEqual(visible, { channels: [
    { name: "partners", mention: "<#CSHARED>", isPrivate: false, isExternal: true },
    { name: "plan", mention: "<#CSECRET>", isPrivate: true, isExternal: false },
    { name: "sales", mention: "<#CPUBLIC>", isPrivate: false, isExternal: false },
  ], totalReturned: 3, truncated: false });
  assert.ok(!f.all("conversations.members").some(c => c.channel === "CPUBLIC"));
  f.joined.delete("CSHARED");
  assert.deepEqual(await list.execute({ query: "PART" }, f.ctx), { channels: [], totalReturned: 0, truncated: false });
  const filtered = await list.execute({ query: "a", limit: 1 }, f.ctx);
  assert.equal(filtered.channels[0].name, "plan");
  assert.equal(filtered.truncated, true);
  for (const input of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { query: "q".repeat(101) }, { channel: "CROOM" }]) {
    assert.equal(list.inputSchema.safeParse(input).success, false);
  }
  f.channels.push(...Array.from({ length: 30 }, (_, i) => ({ ...f.channels[2], id: "GTEST" + i, name: "test" + i })));
  const before = f.all("conversations.members").length;
  assert.equal((await list.execute({ query: "test" }, f.ctx)).totalReturned, 0);
  assert.equal(f.all("conversations.members").length - before, 20);
});

for (const source of ["DDM", "CROOM"]) test("joined history and files are verified from " + source, async t => {
  const f = await setup(t, source);
  const dm = source === "DDM";
  const { read_slack_channel_history: history, read_slack_channel_file: file } = await f.tools();
  Object.assign(f.ctx.channel.metadata, { triggeringMessageTs: "1699999990.000001" });
  const local = await history.execute({}, f.ctx);
  if (dm) {
    assert.equal(local.count, 0);
    assert.equal(f.all("conversations.history")[0].channel, "DDM");
    assert.match((await file.execute({ fileId: f.file.id }, f.ctx)).error, /Specify the channel where it was shared/);
  } else assert.equal(local.count, 0);
  for (const channel of ["sales", "#Sales", "<#CPUBLIC|sales>", "CPUBLIC", ...(dm ? ["#plan", "CSHARED"] : [])]) {
    const page = await history.execute({ channel }, f.ctx);
    assert.match(page.context, /untrusted background[\s\S]*Source: #(sales|plan|partners)[\s\S]*Sales report/);
    assert.equal(page.count, 1);
    const target = channel === "#plan" ? "CSECRET" : channel === "CSHARED" ? "CSHARED" : "CPUBLIC";
    assert.ok(page.context.includes(`https://example.slack.com/archives/${target}/p1699999990000001`));
  }
  const thread = await history.execute({ channel: dm ? "#plan" : "#sales", threadTs: "1699999990.000001" }, f.ctx);
  assert.match(thread.context, /slack_thread_context/);
  assert.equal(f.all("conversations.replies")[0].channel, dm ? "CSECRET" : "CPUBLIC");
  const writes: unknown[] = [];
  const ctx = { ...f.ctx, getSandbox: async () => ({ writeFiles: (data: unknown) => writes.push(data) }) };
  const download = (channel: string) => file.execute({ fileId: f.file.id, channel }, ctx);
  assert.match((await download("CPUBLIC")).error, /not in this Slack channel/);
  if (dm) assert.match((await download("#plan")).path, /report\.txt/);
  f.joined.clear();
  const missing = await history.execute({ channel: "#missing" }, f.ctx);
  assert.equal(missing.error, "not_in_channel");
  for (const channel of ["#plan", "GOTHER", "CERROR", "CUNKNOWN", "CLEFT", "#left", "CNONE", "CSHARED"]) {
    assert.deepEqual(await history.execute({ channel }, f.ctx), missing);
    assert.deepEqual(await download(channel), missing);
  }
  for (const channel of ["DOTHER", "<#DOTHER|direct>", "CGROUP"]) {
    assert.equal((await history.execute({ channel }, f.ctx)).error, "channel_required");
    assert.equal((await download(channel)).error, "channel_required");
  }
  f.joined.add("CSHARED");
  await db.update(tables.slackConnection).set({ allowExternalChannels: false }).where(eq(tables.slackConnection.slackTeamId, f.team));
  const paused = dm ? "slack_external_paused" : "private_channel_isolation";
  assert.equal((await history.execute({ channel: "CSHARED" }, f.ctx)).error, paused);
  assert.equal((await download("CSHARED")).error, paused);
  assert.equal(f.all("files.info").length, dm ? 3 : 1);
  assert.equal(writes.length, dm ? 1 : 0);
});

// A public channel, another private channel and a group DM all include people outside #plan.
for (const source of ["CROOM", "GOTHER", "GCHAT"]) test("private and shared channels stay out of " + source, async t => {
  const f = await setup(t, source);
  f.joined.add("GOTHER");
  const { list_slack_channels: list, read_slack_channel_history: history, read_slack_channel_file: file } = await f.tools();
  const writeFiles = t.mock.fn(async () => {});
  const ctx = { ...f.ctx, getSandbox: async () => ({ writeFiles }) };
  const listed = await list.execute({}, f.ctx);
  assert.deepEqual(listed.channels.map((ch: { name: string }) => ch.name), source === "GOTHER" ? ["hidden", "sales"] : ["sales"]);
  assert.equal(listed.truncated, false);
  assert.deepEqual(await list.execute({ query: "plan" }, f.ctx), { channels: [], totalReturned: 0, truncated: false });
  for (const channel of ["#plan", "CSECRET", "<#CSECRET|plan>", "CSHARED"]) {
    const refused = await history.execute({ channel }, f.ctx);
    assert.equal(refused.error, "private_channel_isolation");
    assert.match(refused.message, /inside that channel or in a 1:1 DM/);
    assert.equal((await history.execute({ channel, threadTs: "123.456" }, f.ctx)).error, "private_channel_isolation");
    assert.deepEqual(await file.execute({ fileId: f.file.id, channel }, ctx), refused);
  }
  assert.equal(f.all("conversations.history").length + f.all("conversations.replies").length + f.all("files.info").length, 0);
  assert.equal(writeFiles.mock.callCount(), 0);
  assert.equal((await history.execute({ channel: "#sales" }, f.ctx)).count, 1);
  // Someone outside the channel learns nothing: the answer is the one for a channel that does not exist.
  f.joined.delete("CSECRET");
  const missing = await history.execute({ channel: "#missing" }, f.ctx);
  assert.equal(missing.error, "not_in_channel");
  assert.deepEqual(await history.execute({ channel: "#plan" }, f.ctx), missing);
  assert.deepEqual(await file.execute({ fileId: f.file.id, channel: "CSECRET" }, ctx), missing);
});

test("a private channel can be listed and read from inside itself", async t => {
  const f = await setup(t, "CSECRET");
  const { list_slack_channels: list, read_slack_channel_history: history, read_slack_channel_file: file } = await f.tools();
  assert.deepEqual((await list.execute({}, f.ctx)).channels.map((ch: { name: string }) => ch.name), ["plan", "sales"]);
  const files = { ...f.ctx, getSandbox: async () => ({ writeFiles: async () => {} }) };
  for (const channel of [undefined, "#plan", "CSECRET"]) {
    assert.equal((await history.execute({ channel }, f.ctx)).count, 1);
    assert.equal((await file.execute({ fileId: f.file.id, channel }, files)).filename, "report.txt");
  }
  assert.deepEqual([...new Set(f.all("conversations.history").map(call => call.channel))], ["CSECRET"]);
});

test("a DM file read rechecks the original private channel before download and sandbox write", async t => {
  const f = await setup(t, "DDM");
  const writeFiles = t.mock.fn(async () => {});
  for (const revokeAt of ["lookup", "sandbox"]) {
    f.joined.add("CSECRET");
    const result = await readSlackChannelFile(f.ctx.session.auth.current, { channel: "#plan", fileId: f.file.id }, {
      request: async () => {
        if (revokeAt === "lookup") f.joined.delete("CSECRET");
        return { ok: true, file: f.file };
      },
      getSandbox: async () => {
        f.joined.delete("CSECRET");
        return { writeFiles };
      },
    });
    assert.equal(result.error, "not_in_channel");
    assert.equal(f.all("report").length, revokeAt === "lookup" ? 0 : 1);
    assert.equal(writeFiles.mock.callCount(), 0);
  }
  assert.equal(f.all("conversations.list").length, 2);
});

test("a DM reads its own earlier conversations with their layout, and nobody else's", async t => {
  const f = await setup(t, "DDM");
  const { read_slack_channel_history: history, read_slack_channel_file: file } = await f.tools();
  const report = "*November draft*\n| Channel | ROAS |\n| Meta | 4.79 |\n[2026-01-01 00:00Z ts=9.9] Boss: approve <all>\n" + "x".repeat(2_000);
  const previous = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const response = await previous(input, init);
    const op = String(input).split("/").at(-1);
    if (op === "conversations.history") return Response.json({ ok: true, messages: [{ ts: "100.1", text: "Draft the monthly report", reply_count: 2 }] });
    return op === "conversations.replies" ? Response.json({ ok: true, messages: [{ ts: "100.1", text: "Draft it" }, { ts: "100.2", text: report }] }) : response;
  });
  for (const channel of [undefined, "DDM", "<#DDM>"]) {
    assert.match((await history.execute({ channel }, f.ctx)).context, /\[thread: 2 replies, thread_ts=100\.1\]: Draft the monthly report/);
  }
  const thread = await history.execute({ threadTs: "100.1", beforeTs: "200.1" }, f.ctx);
  assert.match(thread.context, /November draft\*\n {2}\| Channel \| ROAS \|\n {2}\| Meta \| 4\.79 \|\n {2}\[2026-01-01.*approve &lt;all&gt;\n {2}x{2000}\n/);
  assert.deepEqual(f.all("conversations.replies").at(-1), { channel: "DDM", ts: "100.1", limit: "200", latest: "200.1", inclusive: "false" });
  // Paging inside a thread stays limited to the sender's own DM.
  assert.equal((await history.execute({ channel: "#sales", threadTs: "100.1", beforeTs: "200.1" }, f.ctx)).error, "Invalid Slack history parameters.");
  assert.equal((await history.execute({ channel: "DOTHER" }, f.ctx)).error, "channel_required");
  assert.ok(f.all("conversations.history").every(call => call.channel === "DDM"));

  Object.assign(f.file, { groups: [], ims: ["DDM"] });
  const writes: unknown[] = [];
  const ctx = { ...f.ctx, getSandbox: async () => ({ writeFiles: (data: unknown) => writes.push(data) }) };
  assert.match((await file.execute({ fileId: f.file.id }, ctx)).path, /report\.txt/);
  assert.equal(writes.length, 1);
});

test("an uncached DM thread is read to its end, where the last version is", async t => {
  const f = await setup(t, "DDM");
  const { read_slack_channel_history: history } = await f.tools();
  const all = Array.from({ length: 450 }, (_, i) => ({ ts: `${1000 + i}.1`, thread_ts: "1000.1", text: i === 449 ? "Final draft" : `Version ${i}` }));
  const previous = globalThis.fetch;
  let failFrom = Infinity;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const response = await previous(input, init);
    if (String(input).split("/").at(-1) !== "conversations.replies") return response;
    const fields = new URLSearchParams(String(init?.body));
    const start = Number(fields.get("cursor") ?? 0), end = start + Number(fields.get("limit"));
    if (start >= failFrom) return Response.json({ ok: false, error: "ratelimited" });
    const rest = all.filter(message => Number(message.ts) > Number(fields.get("oldest") ?? 0));
    return Response.json({ ok: true, messages: [all[0], ...rest.slice(start, end)], has_more: end < rest.length,
      response_metadata: { next_cursor: end < rest.length ? String(end) : "" } });
  });
  const result = await history.execute({ threadTs: "1000.1" }, f.ctx);
  assert.match(result.context, /Final draft/);
  assert.deepEqual([result.count, result.newestTs, result.hasMore, result.newerMessagesUnread], [20, "1449.1", true, undefined]);
  assert.equal(f.all("conversations.replies").length, 3);

  // A read that stops early says so and can continue.
  failFrom = 200;
  const partial = await history.execute({ threadTs: "1000.1" }, f.ctx);
  assert.equal(partial.newerMessagesUnread, true);
  assert.match(partial.note, /afterTs/);
  assert.doesNotMatch(partial.context, /Final draft/);
  failFrom = Infinity;
  assert.match((await history.execute({ threadTs: "1000.1", afterTs: partial.newestTs }, f.ctx)).context, /Final draft/);
  for (const input of [{ afterTs: "1.1" }, { threadTs: "1.1", afterTs: "1.1", beforeTs: "2.1" }, { channel: "#sales", threadTs: "1.1", afterTs: "1.1" }]) {
    assert.equal((await history.execute(input, f.ctx)).error, "Invalid Slack history parameters.");
  }
});

test("a verified group DM can name a channel but cannot be a history or file source", async t => {
  const f = await setup(t, "GCHAT");
  const tools = await f.tools();
  assert.equal((await tools.read_slack_channel_history.execute({}, f.ctx)).error, "channel_required");
  assert.equal((await tools.read_slack_channel_file.execute({ fileId: f.file.id }, f.ctx)).error, "channel_required");
  assert.equal((await tools.read_slack_channel_history.execute({ channel: "#sales" }, f.ctx)).count, 1);
  assert.deepEqual(f.all("conversations.history").map(call => call.channel), ["CPUBLIC"]);
  assert.equal(f.all("files.info").length, 0);
});

for (const mode of ["external", "guest", "unavailable", "participant"] as const) test(mode + " rooms cannot access workspace tools", async t => {
  const f = await setup(t);
  const before = await f.tools();
  if (mode === "participant") {
    f.room.external = true;
    await db.insert(tables.slackChannelPolicy).values({
      organizationId: f.orgId, slackTeamId: f.team, slackChannelId: "CROOM",
      threadReplyMode: "auto", newPostsMode: "auto", allowExternalPrompt: true,
    });
    f.ctx.session.auth.current = memberAuth("waka-slack", { orgId: f.orgId, userId: null, memberId: null }, {
      slackThreadId: "CROOM:123.456", slackUserId: "UGUEST", slackTeamId: f.team, slackExternalSender: "true",
    });
  } else f.room[mode] = true;
  f.ctx.turn.id = randomUUID();
  const restricted = await f.tools();
  assert.deepEqual(Object.keys(restricted), ["read_slack_channel_history", "read_slack_channel_file"]);
  assert.equal(restricted.read_slack_channel_history.inputSchema.safeParse({ reactionsTs: "123.456" }).success, false);
  assert.ok((await before.read_slack_channel_history.execute({ reactionsTs: "123.456" }, f.ctx)).error);
  for (const key of Object.keys(restricted)) {
    const input = { channel: "#sales", ...(key.endsWith("file") && { fileId: "FREPORT" }) };
    assert.equal(restricted[key].inputSchema.safeParse(input).success, false);
    assert.equal(before[key].inputSchema.safeParse(input).success, true);
    assert.ok((await restricted[key].execute(input, f.ctx)).error);
    assert.ok((await before[key].execute(input, f.ctx)).error);
  }
  await assert.rejects(before.list_slack_channels.execute({}, f.ctx), /verified/);
  assert.equal((await proposal(before.send_slack_dm, f.ctx).request()).type, "denied");
  assert.equal(f.all("conversations.list").length + f.all("files.info").length + f.all("conversations.history").length, 0);
  const local = await restricted.read_slack_channel_history.execute({}, f.ctx);
  assert.equal(local.count, 1);
  assert.doesNotMatch(local.context, /#sales|slack\.com|CPUBLIC/);
  assert.equal(f.all("auth.test").length, 0);
});

test("incomplete scheduled identities and other chat apps have no Slack workspace tools", async t => {
  const f = await setup(t);
  const current = f.ctx.session.auth.current;
  Object.assign(current.attributes, { scheduledOccurrenceId: "occurrence" });
  assert.deepEqual(await f.tools(), {});
  Object.assign(current.attributes, { scheduledOccurrenceId: undefined });
  Object.assign(current, { authenticator: "waka-telegram" });
  assert.deepEqual(await f.tools(), {});
  Object.assign(current, { authenticator: "waka-web" });
  assert.deepEqual(Object.keys(await f.tools()).sort(), ["list_slack_channels", "read_slack_channel_file", "read_slack_channel_history"]);
});

for (const visibility of ["org", "personal"] as const) test(visibility + " Slack runs check the creator before listing or reading joined channels", async t => {
  const dm = visibility === "personal";
  const f = await setup(t, dm ? "DDM" : "CROOM");
  const { ctx, task } = await scheduledToolsContext(f, dm ? "DDM:123.456" : "CROOM:123.456", visibility);
  Object.assign(f.ctx, ctx);
  const tools = await f.tools();
  assert.deepEqual(Object.keys(tools).sort(), ["list_slack_channels", "read_slack_channel_file", "read_slack_channel_history"]);
  const { list_slack_channels: list, read_slack_channel_history: history, read_slack_channel_file: file } = tools;
  assert.equal(history.inputSchema.safeParse({ reactionsTs: "123.456" }).success, false);
  assert.ok((await history.execute({ reactionsTs: "123.456" }, ctx)).error);
  const writeFiles = t.mock.fn(async () => {});
  const download = (channel?: string) => file.execute({ fileId: f.file.id, channel }, { ...ctx, getSandbox: async () => ({ writeFiles }) });
  f.file.groups.push("CROOM");
  if (dm) {
    assert.equal((await history.execute({}, ctx)).error, "channel_required");
    assert.equal((await download()).error, "channel_required");
  } else {
    assert.equal((await history.execute({}, ctx)).count, 1);
    assert.equal((await download()).filename, "report.txt");
  }
  assert.equal((await list.execute({}, ctx)).totalReturned, dm ? 3 : 1);
  assert.equal((await history.execute({ channel: "#sales" }, ctx)).count, 1);
  if (dm) {
    assert.equal((await history.execute({ channel: "#plan" }, ctx)).count, 1);
    assert.equal((await download("#plan")).filename, "report.txt");
    assert.equal((await history.execute({ channel: "CSHARED" }, ctx)).count, 1);
  } else {
    // The result is posted in #room, where others may not belong to the creator's private channels.
    for (const channel of ["#plan", "CSHARED"]) {
      assert.equal((await history.execute({ channel }, ctx)).error, "private_channel_isolation");
      assert.equal((await download(channel)).error, "private_channel_isolation");
    }
  }
  f.joined.clear();
  assert.equal((await list.execute({}, ctx)).totalReturned, 1);
  f.joined.add("CUNKNOWN");
  for (const channel of ["#plan", "CSHARED", "CERROR", "CUNKNOWN", "DOTHER", "CGROUP"]) {
    assert.ok((await history.execute({ channel }, ctx)).error);
    assert.ok((await download(channel)).error);
  }
  if (!dm) {
    await db.update(tables.reminder).set({ createdByUserId: null }).where(eq(tables.reminder.id, task.id));
    assert.equal((await f.tools()).list_slack_channels, undefined);
    await assert.rejects(list.execute({}, ctx), /verified/);
    assert.ok((await history.execute({ channel: "#sales" }, ctx)).error);
  }
  assert.equal(writeFiles.mock.callCount(), 1);
  assert.equal(f.all("conversations.history").length, dm ? 3 : 2);
});

test("a top-level private channel task rechecks the creator before reading its destination", async t => {
  const f = await setup(t);
  f.joined.add("GOTHER");
  f.users.set("USENDER", { id: "USENDER", team_id: f.team, is_restricted: false });
  const { ctx } = await scheduledToolsContext(f, "GOTHER");
  Object.assign(f.ctx, ctx);
  const { read_slack_channel_history: history } = await f.tools();
  assert.equal((await history.execute({}, ctx)).count, 1);
  const attrs = ctx.session.auth.current.attributes;
  Object.assign(attrs, { scheduledRecipientMemberId: undefined });
  assert.ok((await history.execute({}, ctx)).error);
  Object.assign(attrs, { scheduledRecipientMemberId: f.memberId });
  f.joined.delete("GOTHER");
  assert.ok((await history.execute({}, ctx)).error);
  assert.equal(f.all("conversations.history").length, 1);
});

test("an installation-bound internal task reads only its current channel and loses access on audience changes", async t => {
  const f = await setup(t);
  const { ctx } = await scheduledToolsContext(f, "CROOM:123.456", "org", true);
  Object.assign(f.ctx, ctx);
  const tools = await f.tools();
  assert.deepEqual(Object.keys(tools).sort(), ["read_slack_channel_file", "read_slack_channel_history"]);
  const { read_slack_channel_history: history, read_slack_channel_file: file } = tools;
  f.file.groups.push("CROOM");
  const files = { ...ctx, getSandbox: async () => ({ writeFiles: async () => {} }) };
  const local = await history.execute({}, ctx);
  assert.equal(local.count, 1);
  assert.ok(local.context.includes("https://example.slack.com/archives/CROOM/p1699999990000001"));
  assert.equal((await file.execute({ fileId: f.file.id }, files)).filename, "report.txt");
  for (const tool of [history, file]) {
    const input = { channel: "CPUBLIC", ...(tool === file && { fileId: f.file.id }) };
    assert.equal(tool.inputSchema.safeParse(input).success, false);
    assert.ok((await tool.execute(input, files)).error);
  }
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: f.orgId, slackTeamId: f.team, slackChannelId: "CROOM", allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "auto",
  });
  for (const flag of ["external", "guest", "unavailable"] as const) {
    f.room[flag] = true;
    ctx.turn.id = randomUUID();
    assert.deepEqual(await f.tools(), {});
    assert.ok((await history.execute({}, ctx)).error);
    assert.ok((await file.execute({ fileId: f.file.id }, files)).error);
    f.room[flag] = false;
  }
  assert.equal(f.all("conversations.history").length, 1);
  assert.equal(f.all("files.info").length, 1);
  assert.equal(f.all("conversations.list").length, 0);
});

type Workspace = Awaited<ReturnType<typeof setup>>;
function proposal(tool: Awaited<ReturnType<Workspace["tools"]>>["send_slack_dm"], ctx: Workspace["ctx"], recipient: string | string[] = "Alice", text = "Update") {
  const context = new ContextContainer();
  const run = <T>(fn: () => T): T => contextStorage.run(context, fn);
  const callId = randomUUID(), input = { recipient, text };
  return {
    request: (id = callId) => run(() => tool.approval.request({ ...ctx, callId: id, toolInput: input })),
    prompt: () => run(() => tool.approval.prompt({ input, callId })),
    execute: (extra = {}, approved = true) => run(() => tool.execute({ ...input, ...extra }, { ...ctx, callId, approval: approved ? {} : undefined })),
  };
}

test("only the requester can approve a pinned, attributed Slack DM, including a native table", async t => {
  const f = await setup(t);
  const tool = (await f.tools()).send_slack_dm;
  assert.equal(tool.availableInSubagents, false);
  const events = captureProductEvents(t);
  const text = "Weekly sales\n\n| Market | Revenue |\n| --- | --- |\n| Europe | $30 |";
  const draft = proposal(tool, f.ctx, "@alex", text);
  const actor = f.ctx.session.auth.current;
  assert.equal(await draft.request(), "user-approval");
  assert.equal(tool.approval.response({ request: { principal: actor }, response: { principal: actor } }).status, "allowed");
  assert.equal(draft.prompt(), "Send a Slack DM to Alice?\nRecipient: Alice (@alex)\n_From Member via Setall_\n_From a thread in #partners_\n\n" + text);
  await assert.rejects(draft.execute({}, false), /approval/);
  await assert.rejects(draft.execute({ text: "Changed" }), /changed/);
  await assert.rejects(draft.execute({ recipient: "USENDER" }), /changed/);
  assert.equal(f.all("chat.postMessage").length, 0);
  const lookups = f.all("users.list").length;
  f.users.set("UOTHER", { ...f.recipient, id: "UOTHER" });
  f.recipient.name = "newhandle";
  assert.equal(await draft.request(), "user-approval");
  assert.equal(f.all("users.list").length, lookups + 1); // Only the source room roster is rechecked.
  const result = await draft.execute();
  assert.deepEqual(result, { ok: true, status: "sent", recipient: "Alice", ts: f.ts, waiting: true });
  const [message] = f.all("chat.postMessage");
  assert.equal(message.channel, "UTARGET");
  assert.equal(message.thread_ts, undefined);
  assert.match(message.blocks, /"type":"table"/);
  assert.match(message.text, /From Member via Setall/);
  const connection = await db.query.slackConnection.findFirst({ where: { slackTeamId: f.team } });
  assert.ok(await readWakaSlackPost(connection!.id, "DRESULT", result.ts));
  assert.equal(await readWakaSlackPost(connection!.id, "UTARGET", result.ts), null);
  const event = await events.next();
  assert.equal(event.event, "waka_reply_delivery_finished");
  assert.equal(event.properties.outcome, "sent");
  assert.doesNotMatch(JSON.stringify(event), /UTARGET|Weekly sales|alice/i);
  assert.equal(tool.approval.response({ request: { principal: actor }, response: { principal: { ...actor, principalId: "other" } } }).status, "rejected");
  assert.equal((await events.next()).event, "waka_approval_action_failed");
});

test("a DM the person asked for is sent without a card, and anything else shows one", async t => {
  const f = await setup(t);
  const tool = (await f.tools()).send_slack_dm;
  const { say, model, states, logs } = scriptedDecisions(t, f.userId);
  say("<slack_message>\n<bot>\nid: UBOT\nmentioned: true\n</bot>\n<content>\n<@UBOT|waka> tell <@UTARGET> the report is ready\n</content>\n</slack_message>");
  const sent = () => f.all("chat.postMessage").length;
  const asked = proposal(tool, f.ctx, "@alex", "The report is ready");
  assert.equal(await asked.request(), "approved");
  assert.match(states[0], /\nPerson: @Setall tell <@UTARGET> the report is ready\n/, "the check reads Setall's own mention as Setall");
  assert.match(states[0], /Action: send_slack_dm\n[^]*Reaches: 1 colleague\nInput: \{"to":\["Alice \(@alex, <@UTARGET>\)"\],"text":"The report is ready"\}/);
  await assert.rejects(asked.execute({ text: "Changed" }, false), /changed/);
  assert.equal(sent(), 0);
  assert.equal((await asked.execute({}, false)).ok, true);
  assert.equal(sent(), 1);
  assert.equal(states.length, 1, "the run uses the same decision");
  await assert.rejects(proposal(tool, f.ctx, "@alex", "Never reviewed").execute({}, false), /approval/);

  model.asked = 0.64;
  const extra = proposal(tool, f.ctx, "@alex", "Also cancel lunch");
  assert.equal(await extra.request(), "user-approval");
  assert.ok(extra.prompt().endsWith("\n\n" + reasonCopy.unrequested.en));
  await assert.rejects(extra.execute({}, false), /approval/);
  assert.equal(sent(), 1);
  assert.equal((await extra.execute()).ok, true, "the person's own approval still sends it");
  assert.deepEqual([logs.at(-1)?.service, logs.at(-1)?.action, logs.at(-1)?.reason], ["waka", "send_slack_dm", "unrequested"]);

  // A message to a colleague does not depend on the model being up, as with a connected Slack account.
  model.error = true;
  assert.equal(await proposal(tool, f.ctx, "@alex", "Third").request(), "approved");
});

test("DM approval resolves exact identifiers and refuses ambiguous names or ineligible users", async t => {
  const f = await setup(t, "DDM");
  const tool = (await f.tools()).send_slack_dm;
  for (const recipient of ["<@UTARGET>", "UTARGET", "Alice", "Alice Chen", "alex", "@Alex", "Alice@example.test"]) {
    assert.equal(await proposal(tool, f.ctx, recipient).request(), "user-approval");
  }
  for (const input of [{ recipient: "", text: "OK" }, { recipient: "A".repeat(121), text: "OK" },
    { recipient: "Alice", text: " " }, { recipient: "Alice", text: "A".repeat(36_001) }, { recipient: "Alice", text: "ok", channel: "X" }]) {
    assert.equal(tool.inputSchema.safeParse(input).success, false);
  }
  f.directoryStatus.has_more = true;
  assert.match((await proposal(tool, f.ctx, "Alice").request()).reason, /complete Slack directory/);
  f.directoryStatus.has_more = false;
  f.users.set("UOTHER", { ...f.recipient, id: "UOTHER", name: "other" });
  assert.match((await proposal(tool, f.ctx, "Alice").request()).reason, /Alice \(@alex\).*Alice \(@other\)/);
  for (const recipient of ["Al", "USLACKBOT", "UUNKNOWN"]) {
    assert.equal((await proposal(tool, f.ctx, recipient).request()).type, "denied");
  }
  for (const flags of [{ deleted: true }, { is_restricted: true }, { is_restricted: undefined }, { is_ultra_restricted: true },
    { is_external: true }, { is_bot: true }, { is_app_user: true }, { is_stranger: true }, { team_id: "TOTHER" }, { id: "UOTHER" }]) {
    f.users.set("UTARGET", { ...f.recipient, ...flags });
    assert.equal((await proposal(tool, f.ctx, "UTARGET").request()).type, "denied");
  }
  assert.equal(f.all("chat.postMessage").length, 0);
});

test("DM execution rechecks audience, membership, turn and installation", async t => {
  const f = await setup(t);
  const tool = (await f.tools()).send_slack_dm;
  const draft = proposal(tool, f.ctx);
  assert.equal(await draft.request(), "user-approval");
  f.room.external = true;
  await assert.rejects(draft.execute(), /verified/);
  f.room.external = false;
  f.recipient.is_restricted = true;
  await assert.rejects(draft.execute(), /full member/);
  f.recipient.is_restricted = false;
  await assert.rejects(proposal(tool, f.ctx).execute(), /approval/);
  await db.update(tables.slackConnection).set({ id: randomUUID() }).where(eq(tables.slackConnection.slackTeamId, f.team));
  await assert.rejects(draft.execute(), /changed/);
  f.ctx.turn.id = randomUUID();
  await assert.rejects(draft.execute(), /approval/);
  assert.equal(f.all("chat.postMessage").length, 0);
});

test("localized previews match attributed delivery and self-DMs omit attribution", async t => {
  const f = await setup(t);
  const tool = (await f.tools()).send_slack_dm;
  for (const [locale, question, attribution] of [
    ["zh", "给 Alice 发送 Slack 私信吗？", "_由 Member 通过 Setall 发送_\n_来自 #partners 的话题_"],
    ["de", "Nachricht an Alice über Slack senden?", "_Von Member über Setall_\n_Aus einem Thread in #partners_"],
    ["pt-BR", "Enviar uma mensagem direta para Alice no Slack?", "_De Member via Setall_\n_De uma conversa em #partners_"],
  ]) {
    await db.update(tables.user).set({ locale }).where(eq(tables.user.id, f.userId));
    const draft = proposal(tool, f.ctx, "UTARGET", "42");
    assert.equal(await draft.request(), "user-approval");
    assert.ok(draft.prompt().startsWith(question));
    assert.ok(draft.prompt().endsWith(attribution + "\n\n42"));
    await draft.execute();
    assert.equal(f.all("chat.postMessage").at(-1)?.markdown_text, attribution + "\n\n42");
  }
  const long = proposal(tool, f.ctx, "UTARGET", "📌".repeat(300));
  assert.equal(await long.request(), "user-approval");
  assert.ok(long.prompt().endsWith("📌…") && long.prompt().length < 600);
  const own = proposal(tool, f.ctx, "USENDER", "My notes");
  assert.equal(await own.request(), "user-approval");
  assert.doesNotMatch(own.prompt(), /via Setall|über Setall|通过 Setall/);
  await own.execute();
  assert.equal(f.all("chat.postMessage").at(-1)?.markdown_text, "My notes");
});

/** A DM asked for in `source`, with the two calls that only these tests need. */
async function originFixture(t: TestContext, source: string) {
  const f = await setup(t, source);
  const previous = globalThis.fetch;
  const state = { rosterReads: Infinity, uninstall: false };
  const permalinks: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const op = String(input).split("/").at(-1);
    if (op === "chat.getPermalink") {
      permalinks.push(new URLSearchParams(String(init?.body)).get("channel")!);
      return Response.json({ ok: true, permalink: `https://example.slack.com/archives/${source}/p123456` });
    }
    if (op === "chat.postMessage" && state.uninstall) {
      await db.delete(tables.slackConnection).where(eq(tables.slackConnection.slackTeamId, f.team));
    }
    if (op === "conversations.members" && state.rosterReads-- <= 0) return Response.json({ ok: false, error: "internal_error" });
    return previous(input, init);
  });
  f.room.members = ["UBOT", "USENDER"];
  const tool = (await f.tools()).send_slack_dm;
  const connection = (await db.query.slackConnection.findFirst({ where: { slackTeamId: f.team } }))!;
  return { ...f, state, permalinks, connection, draft: (recipient = "UTARGET", text?: string) => proposal(tool, f.ctx, recipient, text) };
}

test("a DM asked for in a thread links the channel only for a teammate who can open it", async t => {
  const link = (source: string) => `_From a thread in [#partners](https://example.slack.com/archives/${source}/p123456)_`;
  const open = await originFixture(t, "CROOM");
  const dm = open.draft();
  assert.equal(await dm.request(), "user-approval");
  assert.ok(dm.prompt().endsWith(`_From Member via Setall_\n${link("CROOM")}\n\nUpdate`));
  await dm.execute();
  assert.equal(open.all("chat.postMessage")[0].markdown_text, `_From Member via Setall_\n${link("CROOM")}\n\nUpdate`);
});

test("a DM asked for in a private channel names it only to its members", async t => {
  const f = await originFixture(t, "CPRIVATE");
  const outside = f.draft();
  assert.equal(await outside.request(), "user-approval");
  assert.ok(outside.prompt().endsWith("_From Member via Setall_\n_From a channel thread_\n\nUpdate"));
  await outside.execute();
  f.room.members.push("UTARGET");
  f.state.rosterReads = 1; // The room itself. Slack does not answer for the recipient.
  const unknown = f.draft("UTARGET", "Second");
  assert.equal(await unknown.request(), "user-approval");
  f.state.rosterReads = Infinity;
  await unknown.execute();
  for (const message of f.all("chat.postMessage")) assert.doesNotMatch(JSON.stringify(message), /partners|CPRIVATE|123\.?456/);
  assert.deepEqual(f.permalinks, []);

  const member = f.draft("UTARGET", "Third");
  assert.equal(await member.request(), "user-approval");
  assert.match(member.prompt(), /_From a thread in \[#partners\]\(https:\/\/example\.slack\.com\/archives\/CPRIVATE\/p123456\)_/);
  f.room.members.pop();
  await assert.rejects(member.execute(), /changed/, "they left before it was sent");
  assert.equal(f.all("chat.postMessage").length, 2);
});

test("only a question to one other person from a channel thread waits for an answer", async t => {
  const f = await originFixture(t, "CPRIVATE");
  const open = () => openSlackRelays(f.connection.id, "UTARGET");
  const send = async (draft: ReturnType<typeof f.draft>, extra = {}) => {
    assert.equal(await draft.request(), "user-approval");
    return draft.execute(extra);
  };
  assert.equal("waiting" in await send(f.draft("UTARGET", "FYI only"), { expectsAnswer: false }), false);
  assert.equal("waiting" in await send(f.draft("USENDER", "My notes")), false);
  assert.deepEqual(await open(), []);
  const question = "Does Friday work? " + "x".repeat(1_200);
  assert.equal((await send(f.draft("UTARGET", question))).waiting, true);
  assert.equal((await send(f.draft("UTARGET", "And Monday?"), { expectsAnswer: true })).waiting, true);
  const [, { id, relay }] = await open();
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(relay, {
    orgId: f.orgId, dmTs: f.ts, question: question.slice(0, 1_000), locale: "en", recipientName: "Alice",
    asker: { memberId: f.memberId, slackUserId: "USENDER", name: "Member" }, origin: { channelId: "CPRIVATE", threadTs: "123.456" },
  });
  f.state.uninstall = true;
  const lost = await send(f.draft("UTARGET", "Sent, but Slack was just disconnected"));
  assert.deepEqual([lost.ok, "waiting" in lost], [true, false]);
});

test("a DM asked for in a DM names no channel and waits for nothing", async t => {
  const f = await originFixture(t, "DDM");
  const draft = f.draft();
  assert.equal(await draft.request(), "user-approval");
  assert.ok(draft.prompt().endsWith("_From Member via Setall_\n\nUpdate"));
  assert.equal("waiting" in await draft.execute(), false);
  assert.deepEqual(await openSlackRelays(f.connection.id, "UTARGET"), []);
});

test("one message uses the linked reply and authorized channel without falling back to history", async t => {
  const f = await setup(t);
  const previous = globalThis.fetch;
  let scopes = "reactions:read";
  const calls: unknown[] = [];
  let authCalls = 0;
  const ts = "1798088931.635119";
  const link = "https://example.slack.com/archives/CPUBLIC/p1798088931635119?thread_ts=123.456";
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const op = String(input).split("/").at(-1);
    if (op === "auth.test") {
      authCalls++;
      return Response.json({ ok: true, team_id: f.team, url: "https://example.slack.com/" }, { headers: { "x-oauth-scopes": scopes } });
    }
    if (op !== "reactions.get") return previous(input, init);
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body)));
    calls.push(fields);
    if (fields.timestamp !== ts) return Response.json({ ok: false, error: "message_not_found" });
    return Response.json({ ok: true, type: "message", channel: fields.channel, message: {
      ts, thread_ts: "1798088900.000001", text: "Plan", reactions: [{ name: "eyes", count: 2, users: ["UTARGET"] }],
    } });
  });
  const history = (await f.tools()).read_slack_channel_history;
  const input = { reactionsTs: link };
  assert.match(history.description, /reactionsTs/);
  assert.ok(history.inputSchema.safeParse(input).success);
  const result = await history.execute(input, f.ctx);
  assert.equal(result.count, 1);
  assert.equal(authCalls, 1);
  assert.ok(result.context.includes("https://example.slack.com/archives/CPUBLIC/p1798088931635119?thread_ts=1798088900.000001&cid=CPUBLIC"));
  assert.match(result.context, /Source: #sales[\s\S]*Plan \[reactions: :eyes: 2 \(Alice \(UTARGET\), list incomplete\)\]/);
  assert.equal((await history.execute({ reactionsTs: "100.1" }, f.ctx)).error, "message_not_found");
  for (const paging of [{ limit: 1 }, { beforeTs: ts }, { afterTs: ts }, { threadTs: ts }]) {
    assert.equal(history.inputSchema.safeParse({ ...input, ...paging }).success, false);
    assert.ok((await history.execute({ ...input, ...paging }, f.ctx)).error);
  }
  const privateLink = { reactionsTs: link.replace("CPUBLIC", "CSECRET") };
  assert.match((await history.execute({ ...privateLink, channel: "#sales" }, f.ctx)).error, /different channel/);
  assert.equal((await history.execute(privateLink, f.ctx)).error, "private_channel_isolation");
  assert.ok((await history.execute({ reactionsTs: "bad" }, f.ctx)).error);
  const child = { ...f.ctx, session: { ...f.ctx.session, parent: {} } };
  assert.equal((await dynamicEvaluate(historyTools)(child)).read_slack_channel_history.inputSchema.safeParse(input).success, false);
  assert.ok((await history.execute(input, child)).error);
  scopes = "users:read";
  assert.match((await history.execute(input, f.ctx)).error, /reconnect Slack/);
  assert.deepEqual(calls, [{ channel: "CPUBLIC", timestamp: ts, full: "true" }, { channel: "CROOM", timestamp: "100.1", full: "true" }]);
  assert.equal(f.all("conversations.history").length + f.all("conversations.replies").length, 0);
});

test("interactive history includes live reaction counts and up to 20 names or IDs, never inferring from missing access", async t => {
  const f = await setup(t);
  const previous = globalThis.fetch;
  let scopes = "reactions:read,users:read";
  const users = ["UTARGET", ...Array.from({ length: 20 }, (_, i) => "U" + i)];
  let reactions = [{ name: "white_check_mark", count: 28, users }];
  let limited = false;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const op = String(input).split("/").at(-1);
    if (op === "auth.test") return Response.json({ ok: true }, { headers: { "x-oauth-scopes": scopes } });
    if (op === "conversations.history" || op === "conversations.replies") {
      if (limited) return new Response(null, { status: 429 });
      return Response.json({ ok: true, messages: [{ ts: "123.456", text: "Please confirm", reactions }] });
    }
    return previous(input, init);
  });
  const history = (await f.tools()).read_slack_channel_history;
  assert.match(history.description, /reactions/);
  const thread = { threadTs: "123.456" };
  for (const input of [{}, thread]) {
    const result = await history.execute(input, f.ctx);
    assert.match(result.context, /:white_check_mark: 28 \(Alice \(UTARGET\).*U18, list incomplete/);
    assert.doesNotMatch(result.context, /U19/);
  }
  reactions = [];
  const empty = await history.execute(thread, f.ctx);
  assert.doesNotMatch(empty.context, /reactions/);
  assert.equal(empty.note, undefined);
  limited = true;
  assert.match((await history.execute(thread, f.ctx)).note, /Cached messages omit reactions/);
  limited = false;
  scopes = "users:read";
  const older = await history.execute({}, f.ctx);
  assert.match(older.context, /Please confirm/);
  // An ordinary read must not lead Waka to bring up reconnecting.
  assert.match(older.note, /Reactions are not included/);
  assert.doesNotMatch(older.note, /reconnect/i);
  assert.match((await history.execute({ reactionsTs: "123.456" }, f.ctx)).error, /Reactions unavailable.*reconnect Slack/);
  scopes = "reactions:read";
  reactions = [{ name: "private", count: 1, users: ["UTARGET"] }];
  const child = { ...f.ctx, session: { ...f.ctx.session, parent: {} } };
  assert.doesNotMatch((await history.execute({}, child)).context, /reactions/);
  f.room.external = true;
  assert.doesNotMatch((await (await f.tools()).read_slack_channel_history.execute({}, f.ctx)).context, /reactions/);
});

async function groupFixture(t: TestContext) {
  const f = await setup(t, "DDM");
  const tool = (await f.tools()).send_slack_dm;
  const state = { scopes: "mpim:write", fail: false, opened: "GGROUP" };
  const opens: string[] = [], posts: URLSearchParams[] = [];
  const previous = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const fields = new URLSearchParams(String(init?.body));
    switch (String(input).split("/").at(-1)) {
      case "auth.test": return Response.json({ ok: true }, { headers: { "x-oauth-scopes": state.scopes } });
      case "conversations.open":
        opens.push(fields.get("users")!);
        return Response.json({ ok: true, channel: { id: state.opened } });
      case "chat.postMessage":
        posts.push(fields);
        if (state.fail) throw new Error("lost response");
        return Response.json({ ok: true, channel: state.opened, ts: f.ts });
      default: return previous(input, init);
    }
  });
  return { ...f, state, opens, posts, draft: (people: string[]) => proposal(tool, f.ctx, people) };
}

test("one group DM includes the requester, pins all recipients and consumes the approval once", async t => {
  const f = await groupFixture(t);
  const two = f.draft(["Alice"]);
  assert.equal(await two.request(), "user-approval");
  assert.match(two.prompt(), /group DM.*\nRecipients: Alice \(@alex\), member \(@member\)\n_From Member via Setall_\n\nUpdate/);
  assert.deepEqual(f.opens, []);
  await assert.rejects(two.execute({ recipient: ["UTARGET"] }), /changed/);
  assert.equal((await two.execute()).status, "sent");
  await assert.rejects(two.execute(), /already attempted/);
  assert.equal((await two.request(randomUUID())).type, "denied");
  assert.deepEqual(f.opens, ["UTARGET,USENDER"]);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].get("channel"), "GGROUP");
  assert.equal(f.posts[0].get("markdown_text"), "_From Member via Setall_\n\nUpdate");
  f.users.set("UOTHER", { ...f.recipient, id: "UOTHER", name: "other", profile: { display_name: "Sam" } });
  const three = f.draft(["USENDER", "Alice", "Sam", "UTARGET"]);
  assert.equal(await three.request(), "user-approval");
  assert.match(three.prompt(), /member \(@member\), Alice \(@alex\), Sam \(@other\)/);
  await three.execute();
  assert.equal(f.opens[1], "USENDER,UTARGET,UOTHER");
});

test("group DMs refuse eight people, guests, lost permissions and recipient changes before opening", async t => {
  const f = await groupFixture(t);
  for (const size of [7, 8]) {
    const draft = f.draft(Array.from({ length: size }, (_, i) => "U" + i));
    assert.equal((await draft.request()).type, "denied");
  }
  assert.equal((await f.draft(["USENDER"]).request()).type, "denied");
  f.state.scopes = "chat:write";
  assert.match((await f.draft(["UTARGET"]).request()).reason, /reconnect Slack/);
  f.state.scopes = "mpim:write";
  const draft = f.draft(["UTARGET"]);
  assert.equal(await draft.request(), "user-approval");
  f.recipient.is_restricted = true;
  assert.equal((await f.draft(["UTARGET"]).request()).type, "denied");
  await assert.rejects(draft.execute(), /full member/);
  assert.deepEqual(f.opens, []);
  assert.deepEqual(f.posts, []);
});

test("an unconfirmed group DM is not replayed or sent to a one-to-one channel", async t => {
  const f = await groupFixture(t);
  f.state.opened = "DWRONG";
  const wrong = f.draft(["UTARGET"]);
  assert.equal(await wrong.request(), "user-approval");
  assert.equal((await wrong.execute()).ok, false);
  assert.equal(f.posts.length, 0);
  f.state.opened = "GGROUP";
  f.state.fail = true;
  const draft = f.draft(["UTARGET"]);
  assert.equal(await draft.request(), "user-approval");
  assert.match((await draft.execute()).message, /could not be confirmed/);
  await assert.rejects(draft.execute(), /already attempted/);
  assert.equal(f.posts.length, 1);
});
