import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { createReminder, db, ensureChat, LocalDirBlobStore, readDoc, recordRunAudience, refusedResultOf, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq, sql, type SQL } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";
import type { SlackChannelState } from "eve/channels/slack";
import type { ToolContext } from "eve/tools";

import { deleteAccountForUser, setDeletionDepsForTests } from "../../lib/api/deletion";
import { getReminderDetailForOrg } from "../../lib/api/reminders-api";
import { APPROVAL_COPY } from "@waka/protocol/approval-copy";
import slack from "../channels/slack";
import { publishDocTool } from "../tools/docs";
import {
  clearOrgSlackReviews, expireAllSlackReviews, isExternalSlackTurn, SLACK_EXT_REVIEW_POST_ACTION_ID as post,
  SLACK_EXT_REVIEW_POST_AUTO_ACTION_ID as postAuto, SLACK_EXT_REVIEW_REJECT_ACTION_ID as reject, stageSlackFile,
} from "./slack-external-review";
import { resendResult } from "./resend-result";
import { dispatchDueReminders } from "./scheduled-run";
import { recordSlackReplyPart } from "./final-reply";
import { memoryGrant } from "./memory-scope";
import { rememberCatalogAction } from "./tool-progress";
import { turnModel } from "./model-selection";
import { memberAuth } from "./whatsapp-auth";
import { closedChatTurn } from "./slack-channel-manage";
import { readSlackRoom } from "./slack-channel-meta";
import { slackSessionAddress } from "./slack-auth";
import { slackButtonIds } from "./slack-button-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { cleanSlackProgress, progressEcho } from "./slack-progress";
import { readWakaSlackPost, SLACK_PROGRESS_PREFIX } from "./slack-thread-cache";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { SessionKey } = requireEve("#context/keys.js");
const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");
const adapter = Reflect.get(slack, "adapter");
const route = slack.routes.find(entry => entry.method === "POST");
assert.ok(route && route.transport !== "websocket");
const webhook = route.handler;
const secret = "fixture-secret";
const permalink = "https://example.slack.com/archives/CROOM/p123456";
after(() => db.$client.end());

type Button = { action_id: string; value: string; style: string; text: { text: string }; confirm?: { text: { text: string } } };
type Block = { type: string; text?: string; elements?: Button[] };

async function fixture(t: TestContext, locale = "en", external = true, channel = "CROOM", unavailable = false, deferStart = false) {
  const { makeContext, room, directory, orgId, memberId, userId } = await slackWorkspace(t);
  await db.update(tables.user).set({ locale }).where(eq(tables.user.id, userId));
  process.env.SLACK_SIGNING_SECRET = secret;
  process.env.WAKA_BILLING = "0";
  process.env.FLAGS = "";
  process.env.WAKA_FLAG_SLACK_EXTERNAL_UX = orgId;
  room.external = external;
  room.unavailable = unavailable;
  const tool = makeContext(channel);
  const { session, turn, channel: { metadata }, abortSignal } = tool;
  const blobs = new LocalDirBlobStore(directory);
  const publish = publishDocTool(() => blobs, "https://example.test");
  async function doc(title = "Report") {
    const result = await publish.execute({ title, markdown: "# Findings" }, tool as unknown as ToolContext);
    assert.ok("url" in result);
    const docId = new URL(result.url).pathname.split("/").at(-1)!;
    const found = await readDoc({ userId, docId });
    assert.equal(found.doc.visibility, "team");
    await assert.rejects(readDoc({ docId }), /not_found/);
    const prefix = orgId + "/docs/" + docId + "/";
    assert.equal((await Array.fromAsync(blobs.objects().list(prefix))).length, 2);
    return {
      docId, url: result.url,
      async removed() {
        await assert.rejects(readDoc({ userId, docId }), /not_found/);
        assert.equal(await db.query.doc.findFirst({ where: { id: docId } }), undefined);
        assert.deepEqual(await Array.fromAsync(blobs.objects().list(prefix)), []);
      },
    };
  }
  const { channelId, threadTs, teamId } = metadata;
  const turnId = turn.id;
  const calls: { operation: string; fields: Record<string, string> }[] = [];
  const uploads: string[] = [];
  const publicAtPost: string[] = [];
  const fallback = globalThis.fetch;
  let serial = 0;
  let fail = "";
  let verification: Promise<void> | undefined;
  t.mock.method(globalThis, "fetch", async (input: Request | URL | string, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const operation = url.pathname.split("/").at(-1)!;
    const fields: Record<string, string> = new Headers(init?.headers).get("content-type")?.includes("application/json")
      ? JSON.parse(String(init?.body)) : Object.fromEntries(new URLSearchParams(String(init?.body)));
    calls.push({ operation, fields });
    if (operation === "users.info") await verification;
    if (operation === "users.info" && fields.user === "UPARTNER") {
      return Response.json({ ok: true, user: { id: fields.user, team_id: "TPARTNER", is_restricted: false } });
    }
    if (operation === "conversations.replies" && fail === "recover card") {
      fail = "";
      const blocks = JSON.parse(calls.find(item => item.operation === "chat.postMessage")!.fields.blocks);
      return Response.json({ ok: true, messages: [
        { user: "UOTHER", ts: "99.0", blocks },
        { user: "UBOT", ts: "99.1", blocks: [{ type: "section" }] },
        { user: "UBOT", ts: "99.2", blocks },
      ] });
    }
    if (operation === "chat.postMessage" && fail === "ratelimited") {
      fail = "";
      return Response.json({ ok: false, error: "ratelimited" });
    }
    if (operation === "chat.postMessage" && fail === "lost response") {
      fail = "";
      throw new Error("Disconnected after Slack accepted the card");
    }
    if (operation.startsWith("users.") || operation.startsWith("conversations.")) return fallback(input, init);
    if (fail === operation || (fail === "external" && fields.channel === channelId)) {
      fail = "";
      if (operation === "chat.getPermalink") throw new Error("Network unavailable");
      return Response.json({ ok: false, error: "channel_not_found" });
    }
    switch (operation) {
      // Slack links to a message by its channel, never by the ID of the person in a DM.
      case "chat.getPermalink": return Response.json(/^[CDG]/.test(fields.channel) ? { ok: true, permalink } : { ok: false, error: "channel_not_found" });
      case "chat.postMessage":
        if (fields.channel === channelId && channelId !== "DPREVIEW") {
          for (const [, docId] of (fields.markdown_text ?? "").matchAll(/\/p\/([a-f0-9-]+)/g)) {
            publicAtPost.push((await readDoc({ docId })).doc.id);
          }
        }
        return Response.json({ ok: true, channel: fields.channel === "USENDER" ? "DPREVIEW" : fields.channel,
          ts: Math.floor(Date.now() / 1000) + "." + String(++serial).padStart(6, "0") });
      case "files.getUploadURLExternal":
        return Response.json({ ok: true, upload_url: "https://files.slack.com/upload", file_id: "F" + ++serial });
      case "upload":
        uploads.push(Buffer.from(init?.body as Uint8Array).toString());
        return new Response("OK");
      case "files.completeUploadExternal": return Response.json({ ok: true, files: JSON.parse(fields.files) });
      case "chat.update": return Response.json({ ok: true, channel: fields.channel, ts: fields.ts });
      case "files.delete":
      case "chat.delete": return Response.json({ ok: true });
      case "pressed": return new Response("ok");
      case "chat.postEphemeral":
        notices.push({ user: fields.user, text: fields.text, thread: fields.thread_ts });
        return Response.json({ ok: true });
      default: throw new Error("Unexpected Slack request " + operation);
    }
  });
  const posts: unknown[] = [];
  const notices: { user: string; text: string; thread?: string }[] = [];
  const status: (string | undefined)[] = [];
  const context = new ContextContainer();
  context.set(SessionKey, { sessionId: session.id, ...session });
  const view = emptySessionView();
  const ctx = {
    session, view, continuation: { token: slackSessionAddress(`${channelId}:${threadTs}`, { id: "connection" }, session.auth.current.attributes) }, state: { ...structuredClone(adapter.state), channelId, threadTs, installationTeamId: teamId, triggeringUserId: "USENDER" },
    slack: { ...metadata, request: async (operation: string, fields: Record<string, string>) => {
      if (operation.startsWith("reactions.")) calls.push({ operation, fields });
      return { ok: true };
    } },
    thread: {
      async post(input: unknown) { posts.push(input); return { id: "message" }; },
      async postEphemeral(user: string, input: { text: string }) { notices.push({ user, text: input.text }); return { id: "private" }; },
      async startTyping(text?: string) { status.push(text); },
    },
  };
  async function emit(type: string, data: object = {}) {
    const baseData = type === "turn.started" ? { turnId, cause: { deliveryId: "d1" }, ...data } : { turnId, ...data };
    const event = { type, data: baseData, scope: { turnId } };
    if (type === "interaction.opened" || type === "interaction.settled") {
      foldLine(view, { facts: [event] }, view.position, { retention: "operational" });
    }
    await contextStorage.run(context, () => adapter[type](event, ctx));
  }
  if (!deferStart) await emit("turn.started");
  const all = (name: string) => calls.filter(c => c.operation === name).map(c => c.fields);
  const blocks = (): Block[] => all("chat.postMessage").flatMap(call => JSON.parse(call.blocks ?? "[]"));
  const buttons = () => all("chat.update").flatMap<Block>(call => JSON.parse(call.blocks ?? "[]")).filter(b => b.type === "actions").flatMap(b => b.elements ?? []);
  /** What the card says once its buttons are gone, and what the person who pressed was told. */
  const outcomes = () => all("chat.update").filter(call => !call.blocks.includes('"actions"')).map(call => {
    assert.equal(JSON.parse(call.blocks)[0].text.text, call.text, "nothing but the outcome is left on the card");
    return call.text;
  });
  const told = () => all("pressed").map(call => call.text);
  const writes = () => calls.filter(c => (c.operation === "chat.postMessage" && c.fields.channel === channelId) ||
    (c.operation === "files.completeUploadExternal" && c.fields.channel_id === channelId));
  function privateOnly() {
    assert.deepEqual(posts, []);
    assert.deepEqual(writes(), []);
    assert.deepEqual(all("conversations.open"), []);
    assert.ok(notices.every(n => n.user === "USENDER"));
  }
  async function click(action: string, opts: { user?: string; team?: string; sign?: string; app?: string } = {}) {
    const value = buttons().find(b => b.action_id === action)?.value;
    assert.ok(value, "review controls are available");
    const body = new URLSearchParams({ payload: JSON.stringify({
      type: "block_actions", response_url: "https://hooks.slack.com/actions/T1/1/pressed", api_app_id: opts.app ?? "AAPP", team: { id: opts.team ?? teamId },
      user: { id: opts.user ?? "USENDER" }, actions: [{ action_id: action, value }],
    }) }).toString();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const request = new Request("http://localhost/eve/v1/slack", { method: "POST", body, headers: {
      "content-type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": timestamp,
      "x-slack-signature": "v0=" + createHmac("sha256", opts.sign ?? secret).update(`v0:${timestamp}:${body}`).digest("hex"),
    } });
    const tasks: Promise<unknown>[] = [];
    const response = await webhook(request, { waitUntil: (p: Promise<unknown>) => tasks.push(p) } as unknown as RouteHandlerArgs<SlackChannelState>);
    assert.equal(response.status, opts.sign ? 401 : 200);
    if (!opts.sign && !opts.app && !opts.team) {
      assert.equal(await response.text(), "ok");
      assert.equal(tasks.length, 1);
    } else assert.equal(tasks.length, 0);
    return { finished: Promise.all(tasks) };
  }
  return {
    outcomes, told, emit, run: <T>(work: () => T): T => contextStorage.run(context, work), posts, status, notices, all, buttons, blocks, writes, uploads, privateOnly, click, orgId, memberId, room,
    stage: (filename = "report.pdf", sessionId: string = session.id) => stageSlackFile(orgId, sessionId, turnId, { filename, data: Buffer.from(filename) }, abortSignal, userId),
    reply: (value: string) => emit("content.completed", { kind: "text", phase: "reply", value }),
    settle: (outcome = "completed") => emit("turn.settled", { outcome }),
    files: async () => (await readdir(directory)).filter(name => name !== "objects"),
    doc, userId, tool, publicAtPost, ctx,
    /** What the requester's Activity page keeps of the previews. */
    ended: async () => (await db.select().from(tables.activityItem).where(eq(tables.activityItem.organizationId, orgId))).map(row => row.outcome),
    pending: () => db.query.chatStateCache.findFirst({ where: { cacheKey: buttons()[0].value } }),
    failNext: (operation: string) => { fail = operation; },
    delayVerification: (gate: Promise<void>) => { verification = gate; },
  };
}

test("untargeted Slack reviews keep the original notice and button without destination lookups", async t => {
  const f = await fixture(t);
  delete process.env.WAKA_FLAG_SLACK_EXTERNAL_UX;
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  const initialLookups = f.all("conversations.info").length;
  await f.reply("Check this draft");
  await f.settle();
  f.privateOnly();
  const [dm] = f.all("chat.postMessage");
  assert.equal(dm.text, "The thread in <#CROOM> may include external people. Review before posting.");
  assert.equal(f.buttons()[0].text.text, "Post here");
  // Activity names the channel and links to the card. The card itself uses neither.
  assert.equal(f.all("conversations.info").length, initialLookups + 1);
  assert.deepEqual(f.all("chat.getPermalink").map(call => call.channel), ["DPREVIEW"]);
  await (await f.click(post)).finished;
  assert.equal(f.writes()[0].fields.thread_ts, "123.456");
});

test("a non-matching team keeps the original public Doc warning and review controls", async t => {
  const f = await fixture(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_UX = "org_other";
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  const draft = await f.doc();
  await f.reply("Check this Doc");
  await f.settle();
  f.privateOnly();
  const [dm] = f.all("chat.postMessage");
  assert.equal(dm.text, "Approval makes these Docs public. Anyone with the link can view them. Setall will post the links in <#CROOM>.");
  assert.equal(f.buttons()[0].text.text, "Post here");
  assert.deepEqual(f.all("chat.getPermalink").map(call => call.channel), ["DPREVIEW"]);
  await (await f.click(reject)).finished;
  await draft.removed();
});

test("external Slack reviews show the entire draft and both previews, acknowledge before verification and post once", async t => {
  const f = await fixture(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_UX = f.userId;
  await f.emit("content.completed", { kind: "text", phase: "narration", value: "Working on it" });
  await f.emit("content.completed", { kind: "text", phase: "reply", value: "partial", interrupted: true });
  await f.emit("call.progress", { label: "confidential tool details" });
  assert.deepEqual(f.status, ["Thinking..."]);
  assert.equal(f.all("chat.postMessage").length, 0);
  await Promise.all([f.stage(), f.stage("metrics.xlsx")]);
  const draft = "**Report**\n" + "x".repeat(11988) + "🚀" + "More results.\n".repeat(1200) + "The end.";
  await f.reply(draft);
  await f.settle();
  f.privateOnly();
  const messages = f.all("chat.postMessage");
  assert.ok(messages.length >= 3 && messages.every(m => m.channel === "USENDER" && !m.thread_ts));
  assert.deepEqual(f.all("chat.getPermalink").filter(call => call.channel !== "DPREVIEW"), [{ channel: "CROOM", message_ts: "123.456" }]);
  assert.equal(messages[0].text, `Posts in <#CROOM> as a reply in <${permalink}|this thread> once you approve.`);
  assert.deepEqual(f.blocks().filter(b => b.type === "context").map(b => JSON.stringify(b)),
    [JSON.stringify({ type: "context", elements: [{ type: "mrkdwn", text: "External channels need a review by default, so internal info isn't shared by mistake. Valid for 24 hours." }] })]);
  assert.ok(messages.at(-1)!.blocks.includes(`<${permalink}|this thread>`));
  const markdown = f.blocks().filter(b => b.type === "markdown").map(b => b.text!);
  assert.equal(markdown.join(""), draft);
  assert.ok(markdown.every(text => text.length <= 12_000 && text.isWellFormed()));
  assert.deepEqual(f.buttons().map(b => [b.action_id, b.style, b.text.text]), [[post, "primary", "Post to #partners"], [reject, "danger", "Reject"]]);
  const previews = f.all("files.completeUploadExternal");
  assert.equal(previews.length, 2);
  assert.ok(previews.every(p => p.channel_id === "DPREVIEW" && !p.thread_ts));
  assert.deepEqual(f.uploads.slice().sort(), ["metrics.xlsx", "report.pdf"]);
  assert.equal((await f.files()).length, 2);
  const connection = await db.query.slackConnection.findFirst({ where: { organizationId: f.orgId } });
  assert.equal(await readWakaSlackPost(connection!.id, "CROOM", "123.456"), null);
  const gate = Promise.withResolvers<void>();
  f.delayVerification(gate.promise);
  const prior = f.all("users.info").length;
  const clicks = await Promise.all([f.click(post), f.click(post)]);
  f.privateOnly();
  gate.resolve();
  await Promise.all(clicks.map(c => c.finished));
  assert.ok(f.all("users.info").length > prior);
  assert.equal(f.writes().length, markdown.length + 2);
  assert.ok(f.writes().every(w => w.fields.thread_ts === "123.456"));
  assert.equal(f.writes().map(w => w.fields.markdown_text).join(""), draft);
  assert.deepEqual(f.uploads.slice(2), f.uploads.slice(0, 2));
  assert.ok(await readWakaSlackPost(connection!.id, "CROOM", "123.456"));
  assert.deepEqual(f.all("files.delete").map(d => d.file), previews.map(p => JSON.parse(p.files)[0].id));
  assert.equal(f.all("chat.delete").length, messages.length - 1);
  assert.ok(f.all("chat.delete").every(m => m.channel === "DPREVIEW" && m.ts));
  assert.deepEqual(await f.ended(), ["approved"]);
  assert.deepEqual(f.outcomes(), [`Posted in <#CROOM> · <${permalink}|View>`]);
  assert.deepEqual(f.told(), ["This draft was already handled or has expired."], "only the second press is answered");
  assert.deepEqual(await f.files(), []);
  assert.equal(await f.pending(), undefined);
});

for (const [locale, warning, approve, decline, discarded] of [
  ["zh", "外部", "发送到 #partners", "拒绝", "已放弃这份草稿，没有发出。"],
  ["pt-BR", "Canais externos", "Publicar em #partners", "Rejeitar", "Rascunho descartado. Nada foi publicado."],
]) {
  test(`file-only Slack reviews localize controls and reject without posting (${locale})`, async t => {
    const f = await fixture(t, locale);
    await f.stage();
    await f.settle();
    assert.ok(JSON.stringify(f.blocks().filter(b => b.type === "context")).includes(warning));
    assert.deepEqual(f.buttons().map(b => b.text.text), [approve, decline]);
    await (await f.click(reject)).finished;
    await (await f.click(post)).finished;
    assert.deepEqual(await f.ended(), ["denied"], "the first answer counts");
    f.privateOnly();
    assert.equal(f.all("files.delete").length, 1);
    assert.equal(f.all("chat.delete").length, f.all("chat.postMessage").length - 1);
    assert.deepEqual(f.outcomes(), [discarded]);
    assert.deepEqual(await f.files(), []);
    assert.equal(await f.pending(), undefined);
  });
}

for (const [locale, fallback] of [
  ["en", "Post to thread"], ["zh", "发送到群里"], ["pt-BR", "Publicar no canal"],
]) {
  test(`Slack still sends the review when both destination lookups fail (${locale})`, async t => {
    const f = await fixture(t, locale, true, "CROOM", true);
    f.failNext("chat.getPermalink");
    await f.reply("Review this");
    await f.settle();
    f.privateOnly();
    assert.equal(f.buttons()[0].text.text, fallback);
    const [dm] = f.all("chat.postMessage");
    assert.ok(dm.blocks.includes("<#CROOM>") && dm.blocks.includes('"type":"context"'));
    assert.doesNotMatch(dm.blocks, /undefined|null|archives/);
    if (locale === "en") assert.match(dm.text, /^Posts in <#CROOM> once you approve\./);
    await (await f.click(reject)).finished;
  });
}

test("a missing channel name leaves the thread link available", async t => {
  const f = await fixture(t, "en", true, "CROOM", true);
  await f.reply("Review this");
  await f.settle();
  assert.equal(f.buttons()[0].text.text, "Post to thread");
  assert.ok(f.all("chat.postMessage")[0].blocks.includes(`<${permalink}|this thread>`));
  await (await f.click(reject)).finished;
});

test("a missing permalink keeps the channel label within Slack's limit without splitting a character", async t => {
  const f = await fixture(t);
  f.room.name = "a".repeat(64) + "🚀" + "b".repeat(10);
  f.failNext("chat.getPermalink");
  await f.reply("Review this");
  await f.settle();
  f.privateOnly();
  const label = f.buttons()[0].text.text;
  assert.match(label, /^Post to #a+…$/);
  assert.ok(label.length <= 75 && label.isWellFormed());
  assert.match(f.all("chat.postMessage")[0].text, /^Posts in <#CROOM> once you approve\./);
  await (await f.click(reject)).finished;
});

test("Slack button signatures, installation, requester and live membership must all match before consuming a draft", async t => {
  const f = await fixture(t);
  const draft = await f.doc();
  await f.reply("Sensitive draft");
  await (await f.click(post, { sign: "invalid" })).finished;
  await (await f.click(post, { app: "AOTHER" })).finished;
  await (await f.click(post, { team: "TOTHER" })).finished;
  await (await f.click(post, { user: "UOTHER" })).finished;
  await (await f.click(reject, { user: "UOTHER" })).finished;
  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  await (await f.click(post)).finished;
  f.privateOnly();
  assert.ok(await f.pending());
  await assert.rejects(readDoc({ docId: draft.docId }), /not_found/);
  assert.equal(f.all("chat.delete").length, 0);
});

for (const change of ["title", "visibility", "legacy"]) {
  test("a stale Doc snapshot never publishes its companions: " + change, async t => {
    const f = await fixture(t);
    const first = await f.doc("First");
    const second = await f.doc("Second");
    await f.reply("Review both");
    const pending = (await f.pending())!;
    const review = JSON.parse(pending.value);
    assert.equal(review.docs[0].version, 1);
    assert.equal(review.docs[0].visibility, "team");
    assert.equal(review.docs[0].title, "First");
    if (change === "legacy") {
      delete review.docs[1].version;
      await db.update(tables.chatStateCache).set({ value: JSON.stringify(review) })
        .where(eq(tables.chatStateCache.cacheKey, pending.cacheKey));
    } else {
      await db.update(tables.doc).set(change === "title" ? { title: "Revised" } : { visibility: "public" })
        .where(eq(tables.doc.id, second.docId));
    }
    await (await f.click(post)).finished;
    f.privateOnly();
    assert.equal(await f.pending(), undefined);
    assert.equal((await readDoc({ userId: f.userId, docId: first.docId })).doc.visibility, "team");
    const { doc } = await readDoc({ userId: f.userId, docId: second.docId });
    assert.equal(doc.title, change === "title" ? "Revised" : "Second");
    assert.equal(doc.visibility, change === "visibility" ? "public" : "team");
    assert.match(f.all("chat.postMessage").at(-1)!.text, /fresh review/);
  });
}

test("a failure enabling review buttons reclaims the saved review and private preview", async t => {
  const f = await fixture(t);
  const draft = await f.doc();
  f.failNext("chat.update");
  await f.reply("Check this");
  f.privateOnly();
  assert.doesNotMatch(f.all("chat.postMessage")[0].blocks, /"actions"/);
  assert.equal(f.all("chat.delete").length, 1);
  assert.equal(await f.pending(), undefined);
  await draft.removed();
});

test("a failed first post keeps the same review expiry and previews for an explicit retry", async t => {
  const f = await fixture(t);
  await f.stage();
  const draft = await f.doc();
  process.env.WAKA_DOCS_PUBLIC_ORIGIN = "https://share.example.test";
  await f.reply(`Please review ${draft.url}`);
  const before = await f.pending();
  f.failNext("external");
  await (await f.click(post)).finished;
  assert.deepEqual((await f.pending())?.expiresAt, before?.expiresAt);
  const retry = JSON.parse((await f.pending())!.value);
  assert.equal(retry.docs[0].url, draft.url);
  assert.equal(retry.text, `Please review ${draft.url}`);
  assert.equal((await f.files()).length, 1);
  assert.equal(f.all("chat.delete").length, 0);
  await assert.rejects(readDoc({ docId: draft.docId }), /not_found/);
  assert.match(f.told().at(-1)!, /retry/);
  await (await f.click(post)).finished;
  assert.equal(f.writes().length, 3);
  assert.equal(await f.pending(), undefined);
  assert.deepEqual(await f.files(), []);
});

test("a thread reply that Slack refuses says why each time it is pressed and adds nothing to the DM", async t => {
  const f = await fixture(t);
  await f.reply("Draft");
  const inDm = () => f.all("chat.postMessage").filter(message => message.channel !== "CROOM").length;
  const before = inDm();
  const press = async () => {
    f.failNext("external");
    await (await f.click(post)).finished;
    return f.told().at(-1);
  };
  f.room.archived = true;
  assert.equal(await press(), "Nothing was posted. <#CROOM> is archived.");
  f.room.archived = false;
  f.room.unavailable = "channel_not_found";
  for (let i = 0; i < 2; i++) assert.equal(await press(), "Nothing was posted. Setall isn't in <#CROOM>. Invite <@UBOT> there, then press the button again.");
  f.room.unavailable = "ratelimited";
  assert.equal(await press(), "I couldn't post the draft. You can retry from the review card.");
  assert.equal(f.told().length, 4);
  assert.equal(inDm(), before);
  f.room.unavailable = false;
  await (await f.click(post)).finished;
  assert.equal(f.writes().at(-1)?.fields.markdown_text, "Draft");
  assert.equal(await f.pending(), undefined);
});

test("partial delivery never replays a successful message", async t => {
  const f = await fixture(t);
  await f.stage();
  const draft = await f.doc();
  await f.reply("Once");
  f.failNext("files.getUploadURLExternal");
  await (await f.click(post)).finished;
  await (await f.click(post)).finished;
  assert.equal(f.writes().length, 1);
  assert.equal((await readDoc({ docId: draft.docId })).doc.visibility, "public");
  assert.equal(await f.pending(), undefined);
  assert.deepEqual(await f.files(), []);
});

test("failed or cancelled Slack turns and session errors keep notices private and remove files", async t => {
  const f = await fixture(t, "en", false);
  f.room.unavailable = true;
  await f.stage();
  const doc0 = await f.doc();
  await f.settle("failed");
  await doc0.removed();
  assert.deepEqual(await f.files(), []);
  assert.match(f.notices[0].text, /error/);
  process.env.WAKA_BILLING = "1";
  await f.stage();
  const doc1 = await f.doc();
  await f.settle("cancelled");
  await doc1.removed();
  assert.deepEqual(await f.files(), []);
  assert.match(f.notices[1].text, /credits/);
  await f.stage();
  const doc2 = await f.doc();
  await f.emit("session.ended", { outcome: "failed" });
  await doc2.removed();
  assert.match(f.notices[2].text, /session/);
  f.privateOnly();
  assert.deepEqual(await f.files(), []);
});

for (const operation of ["chat.postMessage", "files.completeUploadExternal"]) {
  test(`a failed review DM (${operation}) rolls back and only warns the requester`, async t => {
    const f = await fixture(t);
    await f.stage();
    const draft = await f.doc();
    f.failNext(operation);
    await f.reply("Private draft");
    await f.settle();
    f.privateOnly();
    await draft.removed();
    assert.equal(f.notices.length, 1);
    assert.match(f.notices[0].text, /Nothing was posted/);
    assert.equal(f.buttons().length, 0);
    assert.deepEqual(await f.files(), []);
    if (operation.startsWith("files")) assert.equal(f.all("chat.delete").length, 1);
  });
}

test("verified internal Slack replies still use Eve's thread renderer", async t => {
  const f = await fixture(t, "en", false);
  await f.reply("Internal");
  await f.settle();
  assert.deepEqual(f.notices, []);
  assert.deepEqual(f.posts, ["Internal"]);
  assert.equal(f.all("chat.postMessage").length, 0);
});

const callTool = (f: Awaited<ReturnType<typeof fixture>>, name: string) =>
  f.emit("call.requested", { callId: name, owner: { runId: "r1" }, capability: { kind: "tool", name }, input: {} });
const note = (f: Awaited<ReturnType<typeof fixture>>, value: string, interrupted = false) =>
  f.emit("content.completed", { kind: "text", phase: "narration", runId: "r1", value, interrupted });

test("the line before a turn's first tool call is posted once, ahead of the answer", async t => {
  const f = await fixture(t, "en", false);
  await note(f, "I'll go through the four projects first.");
  assert.deepEqual(f.posts, [], "nothing is posted before Setall starts work");
  await callTool(f, "connector_search_actions");
  assert.deepEqual(f.posts, ["I'll go through the four projects first."]);
  await note(f, "Output is truncated, reading the file.");
  await callTool(f, "read_file");
  await f.reply("All four are on track.");
  await f.settle();
  await f.emit("turn.started");
  await callTool(f, "read_file");
  await note(f, "Checking one more file.");
  await callTool(f, "bash");
  assert.deepEqual(f.posts, ["I'll go through the four projects first.", "All four are on track."],
    "working notes stay out, also when a turn starts without a line");
});

for (const [name, external, follow, tool, interrupted] of [
  ["a followed message, which may end in no_reply", false, true, "read_file", false],
  ["a question card", false, false, "ask_question", false],
  ["a cut-off line", false, false, "read_file", true],
  ["a room with people from outside", true, false, "read_file", false],
] as const) {
  test("no opening line is posted for " + name, async t => {
    const f = await fixture(t, "en", external);
    if (follow) Object.assign(f.tool.session.auth.current.attributes, { slackFollow: "true" });
    await note(f, "Checking the budget sheet.", interrupted);
    await callTool(f, tool);
    assert.deepEqual(f.posts, []);
    assert.deepEqual(f.notices, []);
    if (external) f.privateOnly();
    await f.settle();
  });
}

test("a failed room check costs the opening line, not the answer", async t => {
  const f = await fixture(t, "en", false);
  await note(f, "I'll go through the four projects first.");
  f.room.unavailable = true;
  await callTool(f, "read_file");
  f.room.unavailable = false;
  await f.reply("All four are on track.");
  await f.settle();
  assert.deepEqual(f.posts, ["All four are on track."]);
});

async function progressFixture(t: TestContext, channel = "CROOM", attrs: Record<string, string> = {},
  room: Partial<Awaited<ReturnType<typeof fixture>>["room"]> = {}) {
  const f = await fixture(t, "zh", false, channel, false, true);
  Object.assign(f.room, room);
  const auth = f.tool.session.auth.current;
  Object.assign(auth.attributes, attrs);
  if (attrs.slackFollow === "true") {
    await adapter.deliver({ message: "Follow-up", state: { quiet: true }, auth }, f.ctx);
  }
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  await f.emit("turn.started");
  const advance = async (ms: number) => {
    t.mock.timers.tick(ms);
    // Yield to the timer callback. sent() waits for the actual Slack request.
    await new Promise(resolve => setImmediate(resolve));
  };
  async function sent(name: string) {
    await t.waitFor(() => assert.ok(f.all(name).length > 0), { timeout: 2000 });
    return f.all(name)[0];
  }
  return { ...f, advance, sent };
}

const requestApp = (f: Awaited<ReturnType<typeof progressFixture>>) =>
  f.emit("call.requested", { callId: "app", owner: { runId: "r1" },
    capability: { kind: "tool", name: "integration_execute", label: "SECRET" },
    input: { actionId: "notion.update_page", account: "SECRET" } });

const searchApp = (f: Awaited<ReturnType<typeof progressFixture>>) =>
  f.emit("call.requested", { callId: "search", owner: { runId: "r1" },
    capability: { kind: "tool", name: "integration_search", label: "SECRET" },
    input: { service: "notion", query: "SECRET" } });

test("the first Slack card names the app even when execution starts within the same update window", async t => {
  const f = await progressFixture(t);
  await searchApp(f);
  const [post] = f.all("chat.postMessage");
  assert.equal(post.text, "正在使用 Notion…");
  assert.equal(JSON.parse(post.blocks)[0].title, post.text);
  assert.doesNotMatch(JSON.stringify(post), /SECRET/);
  await f.advance(1_600);
  await f.emit("call.settled", { callId: "search", outcome: "completed" });
  await f.advance(400);
  const actionId = "notion.search";
  rememberCatalogAction({ service: "notion", actionId, operationType: "read" });
  await f.emit("call.requested", { callId: "execute", owner: { runId: "r1" },
    capability: { kind: "tool", name: "integration_execute" }, input: { actionId } });
  await f.advance(999);
  assert.equal(f.writes().length, 1);
  assert.deepEqual(f.all("chat.update"), []);
  await f.advance(1);
  assert.equal((await f.sent("chat.update")).text, "正在查 Notion…");
  await f.settle();
});

test("Slack names the public app on an internal card and keeps a portable step in channel state", async t => {
  const f = await progressFixture(t);
  await requestApp(f);
  assert.equal(f.all("chat.postMessage")[0].text, "正在使用 Notion…");
  assert.equal(f.ctx.state.wakaProgress.step, "connector");
  assert.doesNotMatch(JSON.stringify(f.ctx.state.wakaProgress), /SECRET|update_page/);
  // Simulate a turn that last wrote a legacy step before deployment.
  f.ctx.state = structuredClone(f.ctx.state);
  f.ctx.state.wakaProgress.step = "posthog";
  await callTool(f, "read_file");
  await f.advance(3_000);
  assert.equal((await f.sent("chat.update")).text, "正在读取文件…");
  await f.settle();
});

for (const channel of ["CROOM", "DROOM"]) {
  test("Slack marks a direct request at start and posts progress on the first tool in " + channel, async t => {
    const f = await progressFixture(t, channel, { slackMessageTs: "123.789" });
    const eyes = { channel, timestamp: "123.789", name: "eyes" };
    assert.deepEqual(f.all("reactions.add"), [eyes]);
    assert.deepEqual(f.writes(), []);
    await callTool(f, "read_file");
    assert.equal(f.writes().length, 1);
    await f.reply("Answer");
    await f.settle();
    assert.deepEqual(f.all("reactions.add"), [eyes]);
    assert.deepEqual(f.all("reactions.remove"), [eyes]);
    assert.equal(f.all("chat.delete").length, 1);
  });
}

async function approve(f: Awaited<ReturnType<typeof progressFixture>>, interactionId = "approval1") {
  await f.emit("interaction.opened", { ...approval, interactionId });
  await f.emit("turn.paused", { awaiting: [{ interactionId }] });
  await f.advance(3_000);
  await f.emit("interaction.settled", { interactionId, outcome: "accepted" });
}

test("Slack immediately restores progress for an approved call without a second request", async t => {
  const f = await progressFixture(t, "DROOM");
  const turnId = f.ctx.session.turn.id;
  const request = { callId: "c1", owner: { runId: "r1" }, capability: { kind: "tool", name: "write_file" }, input: {} };
  const view = f.ctx.view;
  foldLine(view, { facts: [
    { type: "turn.started", data: { turnId, cause: { deliveryId: "d1" } } },
    { type: "model.requested", data: { runId: "r1", owner: { turnId } } },
    { type: "call.requested", data: request },
  ] }, view.position, { retention: "operational" });
  await f.emit("call.requested", request);
  assert.equal(f.writes().length, 1);
  await approve(f);
  assert.equal(f.all("chat.delete").length, 1);
  await f.emit("call.started", { callId: "c1", clearedBy: { interactionId: "approval1" } });
  assert.equal(f.writes()[1]?.fields.text, "正在写入文件…");
  await callTool(f, "web_search");
  await f.advance(3_000);
  assert.equal((await f.sent("chat.update")).text, "正在搜索网页…");
  await f.reply("Answer");
  await f.settle();
  assert.equal(f.writes().length, 2);
  assert.equal(f.all("chat.delete").length, 2);
});

test("Slack removes each card before resuming from a second approval in the same turn", async t => {
  const f = await progressFixture(t);
  await approve(f);
  await callTool(f, "read_file");
  assert.equal(f.writes().length, 1);
  await approve(f, "approval2");
  assert.equal(f.all("chat.delete").length, 1);
  await callTool(f, "bash");
  assert.equal(f.writes().length, 2);
  assert.equal(f.writes()[1].fields.text, "正在运行命令…");
  await f.settle();
  assert.equal(new Set(f.all("chat.delete").map(item => item.ts)).size, 2);
});

test("Slack never stacks a resumed card over a failed pause deletion", async t => {
  const f = await progressFixture(t);
  await callTool(f, "read_file");
  assert.equal(f.writes().length, 1);
  f.failNext("chat.delete");
  await approve(f);
  f.failNext("chat.delete");
  await callTool(f, "bash");
  assert.equal(f.all("chat.delete").length, 2);
  await f.settle();
  assert.equal(f.writes().length, 1);
  assert.equal(f.all("chat.delete").length, 3);
  assert.equal(new Set(f.all("chat.delete").map(item => item.ts)).size, 1);
});

test("a late update on a paused Slack instance cannot edit the resumed card", async t => {
  const f = await progressFixture(t);
  const timers = t.mock.method(globalThis, "setTimeout");
  await callTool(f, "read_file");
  const timer = timers.mock.calls.find(call => call.arguments[1] === 3_000);
  clearTimeout(timer?.result);
  const fire = timer?.arguments[0];
  timers.mock.restore();
  assert.ok(typeof fire === "function");
  await callTool(f, "web_search");
  const other: typeof import("./slack-progress") = await import(new URL("./slack-progress.ts?instance=pause", import.meta.url).href);
  f.ctx.state = structuredClone(f.ctx.state);
  await other.stopSlackProgress(f.ctx.state, f.ctx.session.turn.id, "pause");
  await approve(f);
  await callTool(f, "bash");
  assert.equal(f.writes()[1]?.fields.text, "正在运行命令…");
  t.mock.timers.setTime(Date.now() + 4_000);
  await fire();
  assert.deepEqual(f.all("chat.update"), []);
  await f.settle();
  assert.equal(f.writes().length, 2);
  assert.equal(f.all("chat.delete").length, 2);
});

test("Stop removes the Slack card after approval", async t => {
  const f = await progressFixture(t);
  await approve(f);
  await f.advance(12_000);
  assert.deepEqual(f.writes(), [], "approval alone does not show progress");
  await callTool(f, "web_search");
  assert.equal(f.writes().length, 1);
  await f.settle("cancelled");
  await f.advance(30_000);
  assert.equal(f.writes().length, 1);
  assert.equal(f.all("chat.delete").length, 1);
});

test("a slow first Slack progress write still leads to the next step", async t => {
  const f = await progressFixture(t);
  const gate = Promise.withResolvers<void>();
  f.delayVerification(gate.promise);
  const posting = callTool(f, "read_file");
  // The lookups before the write take 800 ms, so it lands later than planned.
  await f.advance(800);
  assert.deepEqual(f.writes(), []);
  gate.resolve();
  await posting;
  assert.equal(f.all("chat.postMessage")[0]?.text, "正在读取文件…");
  await callTool(f, "web_search");
  // An update timed from the planned write would run now, and the three-second guard would drop it for good.
  await f.advance(2_200);
  await db.execute(sql`SELECT pg_sleep(0.2)`);
  assert.deepEqual(f.all("chat.update"), []);
  await f.advance(800);
  assert.equal((await f.sent("chat.update")).text, "正在搜索网页…");
  await f.reply("Answer");
  await f.settle();
  assert.equal(f.writes().length, 1);
  assert.equal(f.all("chat.delete").length, 1);
});

test("Slack coalesces edits to one localized card, then deletes it on reply", async t => {
  const f = await progressFixture(t);
  await note(f, "I’ll check the file.");
  await f.emit("call.requested", { callId: "c1", owner: { runId: "r1" },
    capability: { kind: "tool", name: "read_file", label: "SECRET" }, input: { path: "https://secret.example" } });
  assert.deepEqual(f.posts, ["I’ll check the file."]);
  const [post] = f.all("chat.postMessage");
  assert.equal(post.thread_ts, "123.456");
  assert.equal(post.text, "正在读取文件…");
  assert.equal(post.reply_broadcast, "false");
  const [block] = JSON.parse(post.blocks);
  assert.equal(block.type, "task_card");
  assert.equal(block.title, post.text);
  assert.doesNotMatch(JSON.stringify(post), /read_file|SECRET|https:/);
  await callTool(f, "web_search");
  await callTool(f, "bash");
  // Eve freezes the dispatched state before the update timer runs.
  Object.freeze(f.ctx.state.wakaProgress);
  f.ctx.state = structuredClone(f.ctx.state);
  await f.advance(2999);
  assert.deepEqual(f.all("chat.update"), []);
  await f.advance(1);
  const update = await f.sent("chat.update");
  assert.equal(update.text, "正在运行命令…");
  assert.equal(JSON.parse(update.blocks)[0].block_id, block.block_id);
  await f.reply("Answer");
  assert.equal(f.all("chat.delete")[0]?.ts, update.ts);
  await f.settle();
  assert.deepEqual(f.posts, ["I’ll check the file.", "Answer"]);
  assert.equal(f.writes().length, 1);
  assert.equal(f.all("chat.delete").length, 1);
});

test("an opening after a long think still precedes progress and survives cleanup", async t => {
  const f = await progressFixture(t);
  await f.advance(11_000);
  await note(f, "I’ll check the report.");
  await callTool(f, "web_search");
  assert.deepEqual(f.posts, ["I’ll check the report."]);
  assert.equal((await f.sent("chat.postMessage")).text, "正在搜索网页…");
  await f.settle();
  assert.equal(f.all("chat.delete").length, 1);
  assert.deepEqual(f.posts, ["I’ll check the report."]);
});

for (const end of ["cancelled", "failed", "paused", "approval"] as const) {
  test("Slack removes the DM progress card when " + end, async t => {
    const f = await progressFixture(t, "DROOM");
    await callTool(f, "mcp_SECRET");
    const post = await f.sent("chat.postMessage");
    assert.equal(post.text, "正在使用已连接的服务…");
    if (end === "paused") await f.emit("turn.paused");
    else if (end === "approval") await f.emit("interaction.opened", approval);
    else await f.settle(end);
    assert.equal(f.all("chat.delete").length, 1);
    assert.ok(f.all("chat.delete")[0].ts);
    await f.advance(30_000);
    assert.equal(f.writes().length, 1);
  });
}

async function followed(t: TestContext, reason = "") {
  const f = await progressFixture(t, "CROOM", {
    slackFollow: "true", slackSearchTs: reason === "channel post" ? "123.456" : "123.789",
  }, {
    external: reason === "external", guest: reason === "guest",
    senderGuest: reason === "guest sender", unavailable: reason === "unverified",
  });
  await note(f, "I'll check the report.");
  assert.deepEqual(f.all("reactions.add"), []);
  assert.deepEqual(f.writes(), []);
  assert.deepEqual(f.posts, []);
  return f;
}

for (const kind of ["thread reply", "channel post"]) {
  test("Slack marks an unmentioned " + kind + " and posts one card on the first visible tool", async t => {
    const f = await followed(t, kind);
    const eyes = { channel: "CROOM", timestamp: kind === "channel post" ? "123.456" : "123.789", name: "eyes" };
    await callTool(f, "web_search");
    assert.deepEqual(f.all("reactions.add"), [eyes]);
    const [card] = f.all("chat.postMessage");
    assert.equal(card.thread_ts, "123.456");
    assert.equal(card.text, "正在搜索网页…");
    assert.equal(card.reply_broadcast, "false");
    assert.deepEqual(f.posts, []);
    Object.freeze(f.ctx.state.wakaProgress);
    f.ctx.state = structuredClone(Object.freeze(f.ctx.state));
    await Promise.all([callTool(f, "read_file"), callTool(f, "bash")]);
    await f.reply("Answer");
    await f.settle();
    assert.deepEqual(f.posts, ["Answer"]);
    assert.equal(f.writes().length, 1);
    assert.equal(f.all("chat.delete").length, 1);
    assert.deepEqual(f.all("reactions.add"), [eyes]);
    assert.deepEqual(f.all("reactions.remove"), [eyes]);
  });
}

test("an unmentioned model command keeps its own reaction through parallel tools", async t => {
  const f = await progressFixture(t, "CROOM", {
    slackFollow: "true", slackModelCommand: "fast", slackMessageTs: "123.789", slackSearchTs: "123.789",
  });
  f.run(() => turnModel.update(() => ({
    turnId: f.ctx.session.turn.id, command: "fast", commandApplied: true, internal: true,
    modelId: "test", displayName: "Test", locale: "en",
  })));
  await f.emit("model.started", { runId: "r1" });
  await Promise.all([callTool(f, "read_file"), callTool(f, "web_search")]);
  await f.settle();
  assert.equal(f.writes().length, 1);
  assert.deepEqual(f.all("reactions.add").map(item => item.name), ["zap"]);
  assert.deepEqual(f.all("reactions.remove"), f.all("reactions.add"));
});

test("a rate-limited follow-up does not retry the card on the next tool", async t => {
  const f = await followed(t);
  f.failNext("ratelimited");
  await callTool(f, "web_search");
  await f.advance(5_000);
  await callTool(f, "bash");
  await f.reply("Answer");
  await f.settle();
  assert.equal(f.writes().length, 1);
  assert.deepEqual(f.posts, ["Answer"]);
});

test("an unmentioned reply without tools has no reaction or card", async t => {
  const f = await followed(t);
  await f.advance(30_000);
  assert.deepEqual(f.all("reactions.add"), []);
  await f.reply("Answer");
  await f.settle();
  await f.advance(30_000);
  assert.deepEqual(f.writes(), []);
  assert.deepEqual(f.posts, ["Answer"]);
});

for (const end of ["no_reply", "failed", "cancelled", "paused", "approval"]) {
  test("Slack clears follow-up progress on " + end, async t => {
    const f = await followed(t);
    await f.emit("call.requested", { callId: "hidden", owner: { runId: "r1" }, capability: { kind: "tool", name: "lookup", hidden: true }, input: {} });
    await f.emit("call.requested", { callId: "nested", owner: { callId: "hidden" }, capability: { kind: "tool", name: "bash" }, input: {} });
    await f.advance(11_000);
    assert.deepEqual(f.all("reactions.add"), []);
    assert.deepEqual(f.writes(), []);
    await callTool(f, "web_search");
    assert.equal(f.writes().length, 1);
    assert.equal(f.all("reactions.add").length, 1);
    if (end === "no_reply") await callTool(f, end);
    else if (end === "paused") await f.emit("turn.paused");
    else if (end === "approval") await f.emit("interaction.opened", approval);
    else await f.settle(end);
    assert.equal(f.all("chat.delete").length, 1);
    if (end === "no_reply") await f.settle();
    if (end !== "approval" && end !== "paused") assert.deepEqual(f.all("reactions.remove"), f.all("reactions.add"));
    if (end === "approval") assert.equal(f.posts.length, 1, "only the approval card remains");
    else assert.deepEqual(f.posts, []);
    assert.equal(f.writes().length, 1);
  });
}

for (const reason of ["external", "guest", "guest sender", "unverified", "no_reply"]) {
  test("Slack keeps an unmentioned message quiet for " + reason, async t => {
    const f = await followed(t, reason);
    await callTool(f, reason === "no_reply" ? "no_reply" : "bash");
    await f.advance(12_000);
    await f.settle();
    assert.deepEqual(f.all("reactions.add"), []);
    assert.deepEqual(f.writes(), []);
    assert.deepEqual(f.posts, []);
  });
}

for (const [reason, attrs] of [
  ["follow without a timestamp", { slackFollow: "true" }], ["schedule", { scheduledSegmentId: "s" }],
  ["event", { eventRunId: "e" }], ["external", {}], ["guest", {}], ["unverified", {}], ["no_reply", {}],
] as const) {
  test("Slack suppresses progress for " + reason, async t => {
    const f = await progressFixture(t, "CROOM", attrs, { external: reason === "external" });
    // Recheck the audience at write time even if it was internal at turn start.
    f.room.guest = reason === "guest";
    f.room.unavailable = reason === "unverified";
    if (reason === "no_reply") await callTool(f, "no_reply");
    else {
      await searchApp(f);
      await f.advance(2_000);
      await requestApp(f);
    }
    await f.advance(12_000);
    await f.emit("turn.paused");
    assert.deepEqual(f.writes(), []);
  });
}

for (const operation of ["chat.postMessage", "chat.update"]) {
  test("Slack " + operation + " failure leaves the answer intact", async t => {
    const f = await progressFixture(t);
    f.failNext(operation);
    await callTool(f, "bash");
    assert.equal(f.writes().length, 1);
    await callTool(f, "web_search");
    await f.advance(3_000);
    if (operation === "chat.update") await f.sent("chat.update");
    await f.reply("Answer");
    await f.settle();
    assert.deepEqual(f.posts, ["Answer"]);
    assert.equal(f.writes().length, 1);
    if (operation === "chat.update") assert.equal(f.all("chat.delete").length, 1);
  });
}

test("an interrupted Slack turn recovers only the bot's exact card without a response or echo", async t => {
  const f = await progressFixture(t);
  f.failNext("lost response");
  await callTool(f, "read_file");
  assert.equal(f.writes().length, 1);
  await callTool(f, "web_search");
  await f.advance(5_000);
  await cleanSlackProgress();
  assert.equal(f.all("chat.delete").length, 0);
  f.failNext("recover card");
  await f.settle("failed");
  assert.equal(f.writes().length, 1);
  assert.deepEqual(f.all("chat.delete").map(row => row.ts), ["99.2"]);
});

test("Slack recovers a lost post response from the bot echo and cleans up after a restart", async t => {
  const f = await progressFixture(t);
  f.failNext("lost response");
  await callTool(f, "bash");
  const post = await f.sent("chat.postMessage");
  const app = await db.query.slackConnection.findFirst({ where: { organizationId: f.orgId } });
  assert.ok(app);
  const event = { type: "message", channel: post.channel, thread_ts: post.thread_ts, ts: "100.22", blocks: JSON.parse(post.blocks) };
  assert.equal(progressEcho(app, { ...event, user: "UOTHER" }), undefined);
  await progressEcho(app, { ...event, user: app.botUserId });
  // A replay has only the saved channel state and the durable Slack message address.
  f.ctx.state = structuredClone(f.ctx.state);
  await callTool(f, "web_search");
  await f.advance(4_000);
  assert.equal((await f.sent("chat.update")).ts, event.ts);
  assert.equal(f.writes().length, 1);
  f.failNext("chat.delete");
  await f.settle("cancelled");
  assert.equal(f.all("chat.delete").length, 1);
  await db.execute(sql`UPDATE chat_state_cache SET updated_at = now() - interval '6 minutes'
    WHERE key_prefix = ${SLACK_PROGRESS_PREFIX} AND starts_with(cache_key, ${app.id + ":"})`);
  await cleanSlackProgress();
  await cleanSlackProgress();
  assert.deepEqual(f.all("chat.delete").map(row => row.ts), [event.ts, event.ts]);
  await f.emit("turn.started");
  await callTool(f, "read_file");
  await f.advance(12_000);
  await f.settle();
  assert.equal(f.writes().length, 1);
});

for (const [left, name] of [[true, "posts and reviews nothing"], [false, "leaves the next turn's review alone"]] as const) {
  test("a turn in which Setall left the channel it was asked in " + name, async t => {
    const f = await fixture(t);
    f.run(() => closedChatTurn.update(() => left ? f.ctx.session.turn.id : "earlier turn"));
    await f.reply("I left the channel.");
    await f.settle();
    if (left) f.privateOnly();
    assert.equal(f.notices.length, left ? 0 : 1);
    assert.equal(f.all("chat.postMessage").length > 0, !left);
  });
}

const approval = {
  interactionId: "confirmation", subject: { turnId: "turn" }, request: {
    kind: "approval", prompt: "Approve this lookup?", options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }],
  },
};

test("Slack uses the team language for Eve's budget controls and keeps it through settlement", async t => {
  const f = await fixture(t, "de", false);
  await db.update(tables.organization).set({ replyLanguage: "zh" }).where(eq(tables.organization.id, f.orgId));
  const { createSessionLimitContinuationRequest } = requireEve("#harness/hitl/budget-request.js");
  const budget = createSessionLimitContinuationRequest({ sessionId: "test", turnSequence: 1, windowIndex: 0 });
  await f.emit("interaction.opened", { ...budget, subject: { turnId: "turn" } });
  const card = f.posts[0] as { text: string; blocks: { elements: { options: { value: string; text: { text: string } }[] }[] }[] };
  assert.equal(card.text, APPROVAL_COPY.zh.usageLimitPrompt);
  assert.doesNotMatch(JSON.stringify(card), /usage limit|usage window|Stop now/);
  assert.deepEqual(card.blocks[1].elements[0].options.map(o => [o.value, o.text.text]), [["approve", "批准"], ["deny", "停止"]]);
  for (const [message, optionId] of [["批准", "approve"], ["1", "approve"], ["停止", "deny"]]) {
    const result = await adapter.deliver({ message, state: { wakaTypedText: message } }, f.ctx);
    assert.deepEqual(result.answers, [{ interactionId: budget.interactionId, optionId }]);
  }
  assert.equal((await adapter.deliver({ message: "继续", state: { wakaTypedText: "继续" } }, f.ctx)).answers, undefined);
  const updates: unknown[] = [];
  t.mock.method(f.ctx.slack, "request", async (operation: string, body: unknown) => {
    if (operation === "chat.update") updates.push(body);
    return { ok: true };
  });
  await f.emit("interaction.settled", { interactionId: budget.interactionId, outcome: "declined" });
  assert.match(JSON.stringify(updates), /已停止/);
  assert.doesNotMatch(JSON.stringify(updates), /eve_input:|usage limit/);
});

test("an internal approval stays in the thread", async t => {
  const f = await fixture(t, "en", false);
  await f.emit("interaction.opened", approval);
  assert.equal(f.posts.length, 1);
  assert.equal(f.ctx.state.interactionCards[0].destination, "thread");
  assert.equal(f.notices.length, 0);
  // Everyone in the thread sees this card, but only the requester can answer it.
  assert.match(JSON.stringify(f.posts[0]), /Waiting for <@USENDER> to approve or deny\./);
  assert.doesNotMatch(JSON.stringify(f.posts[0]), /someone/);
});

test("a question that went to the DM from an external thread is pointed to there", async t => {
  const f = await fixture(t, "zh");
  t.mock.method(f.ctx.slack, "request", async (op: string) => op === "conversations.open" ? { ok: true, channel: { id: "DDM" } }
    : op === "chat.getPermalink" ? { ok: true, permalink } : { ok: true, channel: "DDM", ts: "2.0" });
  await f.emit("interaction.opened", { interactionId: "question", subject: { turnId: "turn" }, request: {
    kind: "question", prompt: "Which supplier?", options: [{ id: "a", label: "Acme" }, { id: "b", label: "Birch" }],
  } });
  assert.deepEqual(f.notices.map(notice => notice.user), ["USENDER"]);
  assert.match(f.notices[0].text, /需要你处理一步.*去处理/);
  assert.doesNotMatch(f.notices[0].text, /supplier|Acme/);
  f.privateOnly();
});

test("a card in a DM whose readers Slack cannot confirm is not followed by a message about the DM", async t => {
  const f = await fixture(t, "en", false, "DROOM", true);
  const posted: string[] = [];
  t.mock.method(f.ctx.slack, "request", async (op: string) => {
    if (op === "chat.postMessage") posted.push(op);
    return op === "conversations.open" ? { ok: true, channel: { id: "DROOM" } } : op === "chat.getPermalink" ? { ok: true, permalink } : { ok: true, channel: "DROOM", ts: "2.0" };
  });
  await f.emit("interaction.opened", approval);
  assert.ok(posted.length, "the card is sent");
  assert.deepEqual(f.notices, []);
  assert.deepEqual(f.writes(), []);
});

test("a scheduled run never opens a continuation in a shared Slack channel", async t => {
  const f = await fixture(t, "en", false, "CROOM", false, true);
  Object.assign(f.tool.session.auth.current.attributes, { scheduledOccurrenceId: "occurrence" });
  await f.emit("interaction.opened", { ...approval, request: { ...approval.request, kind: "budget" } });
  assert.equal(f.posts.length + f.all("chat.postMessage").length + f.notices.length, 0);
});

for (const native of [false, true]) {
  test(`external approvals open and settle only in the DM ${native ? "with" : "without"} im:write`, async t => {
    const f = await fixture(t);
    // Slack hides a private notice in a thread without replies, so a question at channel level gets it in the channel.
    f.ctx.state.triggeringMessageTs = native ? "123.789" : "123.456";
    const calls: [string, Record<string, unknown>][] = [];
    t.mock.method(f.ctx.slack, "request", async (op: string, body: Record<string, unknown>) => {
      calls.push([op, body]);
      if (op === "conversations.open") return native ? { ok: true, channel: { id: "DDM" } } : { ok: false, error: "missing_scope" };
      if (op === "chat.getPermalink") return { ok: true, permalink };
      return { ok: true, channel: "DDM", ts: body.blocks ? "2.0" : "1.0" };
    });
    await f.emit("interaction.opened", approval);
    assert.deepEqual(calls.map(([op, body]) => [op, body.channel ?? body.users]), [
      ["conversations.open", "USENDER"], ["chat.getPermalink", "CROOM"],
      ["chat.postMessage", native ? "DDM" : "USENDER"], ["chat.postMessage", "DDM"],
    ]);
    const [card] = f.ctx.state.interactionCards;
    assert.equal(card.destination, "direct-message");
    assert.equal(card.channelId, "DDM");
    assert.equal(card.ts, "2.0");
    const [approve] = slackButtonIds("CROOM:123.456", "confirmation", f.ctx.continuation.token);
    assert.ok(approve.startsWith("eve_input:tok:CROOM:123.456:"));
    assert.ok(JSON.stringify(calls.at(-1)).includes(approve), "a press in the DM names the thread and its session");
    await f.emit("interaction.settled", { interactionId: approval.interactionId, outcome: "accepted" });
    assert.deepEqual(calls.slice(4).map(([op, body]) => [op, body.channel, body.ts]), [["chat.update", "DDM", "2.0"]]);
    assert.deepEqual(f.ctx.state.interactionCards, []);
    assert.deepEqual(f.notices, [{ user: "USENDER", text: `This needs a step from you. I sent it to your DM with Setall. <${permalink}|Open it>`,
      thread: native ? "123.456" : undefined }],
      "the requester learns where the card is, and nothing about what it asks");
    f.privateOnly();
  });
}

for (const [reviewer, error] of [["USENDER,UOTHER", "missing_scope"], ["USENDER", "invalid_auth"]] as const) {
  test(`the DM fallback rejects ${error} for ${reviewer}`, async t => {
    const f = await fixture(t);
    f.ctx.state.triggeringUserId = reviewer;
    const operations: string[] = [];
    t.mock.method(f.ctx.slack, "request", async (op: string) => {
      operations.push(op);
      return { ok: false, error };
    });
    await assert.rejects(f.emit("interaction.opened", approval), new RegExp(error));
    assert.deepEqual(operations, ["conversations.open"]);
    f.privateOnly();
  });
}

test("a partial external approval delivery rolls back the permalink using Slack's resolved DM ID", async t => {
  const f = await fixture(t);
  const deletes: unknown[] = [];
  t.mock.method(f.ctx.slack, "request", async (op: string, body: Record<string, unknown>) => {
    if (op === "conversations.open") return { ok: false, error: "missing_scope" };
    if (op === "chat.getPermalink") return { ok: true, permalink };
    if (op === "chat.postMessage") return body.blocks ? { ok: false, error: "channel_not_found" } : { ok: true, channel: "DDM", ts: "1.0" };
    if (op === "chat.delete") deletes.push(body);
    return { ok: true };
  });
  await assert.rejects(f.emit("interaction.opened", approval), /channel_not_found/);
  assert.deepEqual(deletes, [{ channel: "DDM", ts: "1.0" }]);
  assert.deepEqual(f.ctx.state.interactionCards ?? [], []);
  f.privateOnly();
});

// The link would connect whoever opens it, so a room's card never holds it, and a room with outsiders never sees any card.
for (const [external, scope] of [[true, "team"], [false, "personal"], [false, "choose"], [false, "team"]] as const) {
  const inThread = !external;
  test(`${external ? "an external" : "an internal"} channel's ${scope} sign-in opens and settles in ${inThread ? "the thread" : "a DM"}`, async t => {
    const f = await fixture(t, "en", external);
    const signIn = { name: `connector:github:${scope}:new:0123456789abcdef`, displayName: "GitHub", url: "https://example.test/connect" };
    await f.emit("interaction.opened", { interactionId: "signin", subject: { turnId: "turn" }, request: { kind: "sign-in", prompt: "", signIn } });
    const card = f.ctx.state.wakaSignIns.signin;
    assert.equal(f.notices.length, inThread ? 0 : 1);
    assert.doesNotMatch(JSON.stringify(f.notices), /example\.test|GitHub/);
    const messages = f.all("chat.postMessage");
    assert.deepEqual(messages.map(message => [message.channel, message.thread_ts]), [inThread ? ["CROOM", "123.456"] : ["USENDER", undefined]]);
    const waits = /Waiting for <@USENDER> to connect\. The button works only for them\./;
    if (inThread) {
      assert.match(JSON.stringify(messages[0]), waits);
      assert.doesNotMatch(JSON.stringify(messages[0]), /example\.test/);
    }
    else {
      assert.doesNotMatch(JSON.stringify(messages[0]), waits);
      f.privateOnly();
    }
    assert.ok(card.ts);
    const updates: [string, unknown, unknown][] = [];
    t.mock.method(f.ctx.slack, "request", async (op: string, body: Record<string, unknown>) => {
      updates.push([op, body.channel, body.ts]);
      assert.doesNotMatch(JSON.stringify(body), /example\.test|Waiting/);
      return { ok: true };
    });
    await f.emit("interaction.settled", { interactionId: "signin", outcome: "declined" });
    assert.deepEqual(updates, [["chat.update", inThread ? "CROOM" : "DPREVIEW", card.ts]]);
    assert.equal(f.ctx.state.wakaSignIns, undefined);
  });
}

test("a cancelled turn withdraws its draft and invalidates an already displayed button", async t => {
  const f = await fixture(t);
  await f.stage();
  const draft = await f.doc();
  await f.reply("Discard this");
  await f.settle("cancelled");
  await draft.removed();
  await (await f.click(post)).finished;
  f.privateOnly();
  assert.equal(await f.pending(), undefined);
  assert.deepEqual(await f.files(), []);
  assert.equal(f.all("files.delete").length, 1);
  assert.equal(f.all("chat.delete").length, f.all("chat.postMessage").length);
});

test("an expired review cleans up previews without publishing", async t => {
  const f = await fixture(t);
  await f.stage();
  const draft = await f.doc();
  await f.settle();
  const abandoned = await f.doc();
  await db.update(tables.chatStateCache).set({ expiresAt: new Date(0) }).where(eq(tables.chatStateCache.keyPrefix, "openwaka:slack-review-docs:" + f.orgId));
  await db.update(tables.chatStateCache).set({ expiresAt: new Date(0) }).where(eq(tables.chatStateCache.cacheKey, f.buttons()[0].value));
  await (await f.click(post)).finished;
  f.privateOnly();
  assert.deepEqual(f.outcomes(), [`This draft expired and wasn't posted. <${permalink}|Open the thread>`]);
  assert.deepEqual(f.told(), []);
  await draft.removed();
  await abandoned.removed();
  assert.equal(await f.pending(), undefined);
  assert.deepEqual(await f.files(), []);
  assert.equal(f.all("files.delete").length, 1);
});

test("the scheduled cleanup removes every team's expired drafts without another review and keeps current ones", async t => {
  const f = await fixture(t);
  const [quiet, busy] = [await makeTestOrg(), await makeTestOrg()];
  t.after(() => dropTestOrgs([quiet, busy]));
  const stageFor = (orgId: string) => stageSlackFile(orgId, "session", "turn", { filename: orgId, data: Buffer.from("file") }, new AbortController().signal, f.userId);
  const expire = (where: SQL) => db.update(tables.chatStateCache).set({ expiresAt: new Date(0) }).where(where);
  await f.stage();
  const draft = await f.doc();
  await f.settle();
  const unsent = await f.doc();
  await stageFor(quiet);
  await stageFor(busy);
  await expire(eq(tables.chatStateCache.cacheKey, f.buttons()[0].value));
  await expire(eq(tables.chatStateCache.keyPrefix, "openwaka:slack-review-files:" + quiet));

  assert.equal((await f.files()).length, 3);
  assert.equal(await expireAllSlackReviews(1), 1, "one run removes at most the limit");
  assert.ok(await expireAllSlackReviews() >= 1);
  await draft.removed();
  assert.deepEqual(await f.ended(), ["expired"]);
  assert.equal(await f.pending(), undefined);
  assert.equal(f.all("files.delete").length, 1);
  assert.equal((await f.files()).length, 1, "the busy team's file is still current");
  assert.equal((await readDoc({ userId: f.userId, docId: unsent.docId })).doc.id, unsent.docId);

  await expire(eq(tables.chatStateCache.keyPrefix, "openwaka:slack-review-docs:" + f.orgId));
  assert.ok(await expireAllSlackReviews() >= 1);
  await unsent.removed();
  f.privateOnly();
});

test("parallel sessions with the same turn ID cannot consume each other's files", async t => {
  const f = await fixture(t);
  await f.stage("private.pdf", "other-session");
  await f.stage("mine.pdf");
  await f.settle();
  assert.deepEqual(f.uploads, ["mine.pdf"]);
  await (await f.click(reject)).finished;
  assert.equal((await f.files()).length, 1);
  f.privateOnly();
});

test("organization deletion cleanup clears pending Slack reviews and staged file blobs", async t => {
  const f = await fixture(t);
  await f.stage("org-file.pdf");
  assert.equal((await f.files()).length, 1);
  const draft = await f.doc();
  await f.reply("Pending org draft");
  const staged = await f.doc();
  assert.ok(await f.pending());
  await clearOrgSlackReviews(f.orgId);
  assert.deepEqual(f.outcomes(), [], "only an expired draft leaves a line in the DM");
  await draft.removed();
  await staged.removed();
  assert.equal(await f.pending(), undefined);
  assert.deepEqual(await f.files(), []);
});

test("a turn marked external at turn.started stays marked for file staging until settled", async t => {
  const f = await fixture(t);
  assert.equal(await isExternalSlackTurn(f.orgId, "other-session", "other-turn"), false);
  const rows = await db.query.chatStateCache.findMany({ where: { keyPrefix: `openwaka:slack-review-turn:${f.orgId}` } });
  assert.equal(rows.length, 1);
  const [sessionId, turnId] = JSON.parse(rows[0].cacheKey) as [string, string];
  assert.equal(await isExternalSlackTurn(f.orgId, sessionId, turnId), true);
  await f.settle();
  assert.equal(await isExternalSlackTurn(f.orgId, sessionId, turnId), false);
});

test("Slack guests whose verified email matches a team member can approve and reject their own review", async t => {
  const f = await fixture(t);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
  f.room.senderGuest = true;
  await f.reply("Guest member draft");
  await f.settle();
  await (await f.click(post)).finished;
  assert.equal(f.writes().length, 1);
  assert.equal(f.writes()[0].fields.markdown_text, "Guest member draft");
  assert.equal(await f.pending(), undefined);
});

for (const [locale, warning, thread] of [
  ["en", /public.*Anyone with the link.*<#CROOM>/, "this thread"],
  ["zh", /公开.*任何有链接的人.*<#CROOM>/, "原消息串"],
  ["pt-BR", /públicos.*Qualquer pessoa com o link.*<#CROOM>/, "nesta conversa"],
] as const) {
  test(`Slack Doc previews warn about public access and reject removes the Doc and DM (${locale})`, async t => {
    const f = await fixture(t, locale);
    const draft = await f.doc();
    await f.reply("Review my report");
    await f.settle();
    f.privateOnly();
    const [dm] = f.all("chat.postMessage");
    assert.equal(dm.channel, "USENDER");
    assert.match(dm.text, warning);
    assert.match(dm.blocks, warning);
    assert.ok(dm.blocks.includes(`<${permalink}|${thread}>`));
    assert.ok(dm.blocks.includes(`[Report](${draft.url})`));
    assert.equal(JSON.parse((await f.pending())!.value).docs[0].id, draft.docId);
    await (await f.click(reject)).finished;
    await (await f.click(post)).finished;
    f.privateOnly();
    await draft.removed();
    assert.equal(f.all("chat.delete").length, 0);
    assert.equal(f.outcomes().length, 1);
    assert.equal(await f.pending(), undefined);
  });
}

test("Slack publishes every Doc before one thread post, adding only missing links and preserving the Docs", async t => {
  const f = await fixture(t);
  f.room.external = false; // An external turn stays private even after a successful room lookup.
  const [one, two] = await Promise.all([f.doc("First"), f.doc("Second"), f.stage()]);
  await f.reply(`Read [First](${one.url})`);
  await f.settle();
  f.privateOnly();
  const expected = `Read [First](${one.url})\n\n[Second](${two.url})`;
  assert.equal(f.blocks().find(b => b.type === "markdown")?.text, expected);
  const clicks = await Promise.all([f.click(post), f.click(post)]);
  await Promise.all(clicks.map(c => c.finished));
  assert.deepEqual(f.publicAtPost, [one.docId, two.docId]);
  assert.equal(f.writes().length, 2);
  assert.equal(f.writes()[0].fields.markdown_text, expected);
  assert.ok(f.writes().every(w => w.fields.thread_ts === "123.456"));
  assert.equal(f.all("chat.delete").length, 1);
  assert.equal(f.outcomes().length, 1);
  assert.equal(f.all("files.delete").length, 1);
  assert.deepEqual(await f.files(), []);
  for (const { docId } of [one, two]) assert.equal((await readDoc({ docId })).doc.visibility, "public");
});

test("Slack keeps DM preview links on the app and switches inline and appended links only on approval", async t => {
  const f = await fixture(t);
  process.env.WAKA_DOCS_PUBLIC_ORIGIN = "https://share.example.test/";
  const first = await f.doc("First");
  const second = await f.doc("Second");
  assert.equal(first.url, `https://example.test/p/${first.docId}`);
  await f.reply(`[First](${first.url}) and ${first.url}`);
  await f.settle();
  f.privateOnly();
  const preview = `[First](${first.url}) and [${first.url}](${first.url})\n\n[Second](${second.url})`;
  assert.equal(f.blocks().find(b => b.type === "markdown")?.text, preview);
  await (await f.click(post)).finished;
  assert.equal(f.writes()[0].fields.markdown_text, preview.replaceAll("https://example.test/", "https://share.example.test/"));
});

test("a Doc-only turn in an unverified Slack room is reviewed and posts the link on approval", async t => {
  const f = await fixture(t, "en", false);
  f.room.unavailable = true;
  const draft = await f.doc();
  await f.settle();
  f.privateOnly();
  const link = `[Report](${draft.url})`;
  assert.equal(f.blocks().find(b => b.type === "markdown")?.text, link);
  await (await f.click(post)).finished;
  assert.deepEqual(f.publicAtPost, [draft.docId]);
  assert.equal(f.writes()[0].fields.markdown_text, link);
  assert.equal(f.all("chat.delete").length, 0);
});

test("Slack reviews the entire reply when only the Doc tool saw the room as unverified", async t => {
  const f = await fixture(t, "en", false);
  f.room.unavailable = true;
  const draft = await f.doc();
  f.room.unavailable = false;
  await f.reply(draft.url);
  await f.settle();
  f.privateOnly();
  assert.equal(f.blocks().find(b => b.type === "markdown")?.text, `[${draft.url}](${draft.url})`);
  await (await f.click(reject)).finished;
  await draft.removed();
});

test("a failed second visibility change rolls back the first Doc and keeps the same review for retry", async t => {
  const f = await fixture(t);
  const first = await f.doc("First");
  const second = await f.doc("Second");
  await f.settle();
  const before = await f.pending();
  // A Doc whose author no longer matches the member cannot be published.
  await db.update(tables.doc).set({ createdByUserId: null }).where(eq(tables.doc.id, second.docId));
  await (await f.click(post)).finished;
  f.privateOnly();
  assert.equal((await readDoc({ userId: f.userId, docId: first.docId })).doc.visibility, "team");
  await assert.rejects(readDoc({ docId: first.docId }), /not_found/);
  assert.deepEqual((await f.pending())?.expiresAt, before?.expiresAt);
  assert.match(f.told().at(-1)!, /retry/);
  assert.equal(f.all("chat.delete").length, 0);
  await db.update(tables.doc).set({ createdByUserId: f.userId }).where(eq(tables.doc.id, second.docId));
  await (await f.click(post)).finished;
  assert.deepEqual(f.publicAtPost, [first.docId, second.docId]);
  assert.equal(await f.pending(), undefined);
});

test("deleting an account discards only its pending and staged Slack work in a kept team", async t => {
  const f = await fixture(t);
  const peer = await makeTestUser();
  t.after(() => dropTestUsers([peer]));
  await makeTestMember(f.orgId, peer);
  const draft = await f.doc();
  await f.stage();
  await f.reply("Pending");
  const staged = await f.doc();
  await f.stage("staged.pdf");
  await stageSlackFile(f.orgId, "peer", "turn", { filename: "peer.pdf", data: Buffer.from("peer") }, f.tool.abortSignal, peer);
  setDeletionDepsForTests({ emailSender: null });
  t.after(() => setDeletionDepsForTests(null));
  const result = await deleteAccountForUser({
    session: { userId: f.userId, sessionCreatedAt: new Date() }, acknowledgeOrgsToDelete: [], confirmText: "DELETE",
  });
  assert.ok(result.ok);
  await draft.removed();
  await staged.removed();
  assert.equal(await f.pending(), undefined);
  assert.equal((await f.files()).length, 1);
  assert.equal(f.all("files.delete").length, 1);
  assert.equal(f.all("chat.delete").length, 2);
  assert.ok(await db.query.member.findFirst({ where: { organizationId: f.orgId, userId: peer } }));
  f.privateOnly();
});

test("expired Slack review still removes staged team Docs after the requester is removed from the team", async t => {
  const f = await fixture(t);
  const draft = await f.doc();
  await f.reply("Expired member draft");
  const reviewKey = f.buttons()[0].value;
  await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
  await db.update(tables.chatStateCache).set({ expiresAt: new Date(0) }).where(eq(tables.chatStateCache.cacheKey, reviewKey));
  await (await f.click(post)).finished;
  await draft.removed();
  assert.equal(await f.pending(), undefined);
  f.privateOnly();
});

test("readSlackRoom logs a sanitized error code when conversation metadata is unavailable", async t => {
  const warnings: string[] = [];
  t.mock.method(console, "warn", (msg: unknown) => warnings.push(String(msg)));
  let mode: "scope" | "dirty" | "throw" = "scope";
  t.mock.method(globalThis, "fetch", async () => {
    if (mode === "throw") throw new Error("network down");
    return Response.json({ ok: false, error: mode === "scope" ? "missing_scope" : "bad secret=xoxb" });
  });
  assert.deepEqual(await readSlackRoom("xoxb-test", "D123"), { audience: "unknown" });
  mode = "dirty";
  assert.deepEqual(await readSlackRoom("xoxb-test", "D123"), { audience: "unknown" });
  mode = "throw";
  assert.deepEqual(await readSlackRoom("xoxb-test", "D123"), { audience: "unknown" });
  assert.deepEqual(warnings, [
    "Slack conversation metadata unavailable (missing_scope)",
    "Slack conversation metadata unavailable (invalid_response)",
    "Slack conversation metadata unavailable (request_failed)",
  ]);
});

test("unverified self-DM replies deliver directly to the DM thread without an external review card", async t => {
  const f = await fixture(t, "en", false, "DPREVIEW", true);
  await f.stage("notes.pdf");
  const draft = await f.doc();
  await f.reply("Direct DM answer");
  await f.settle();
  assert.deepEqual(f.buttons(), []);
  assert.equal(f.all("chat.postMessage").length, 1);
  assert.equal(f.all("chat.postMessage")[0].channel, "USENDER");
  assert.equal(f.all("chat.postMessage")[0].thread_ts, "123.456");
  assert.equal(f.all("chat.postMessage")[0].markdown_text, `Direct DM answer\n\n[Report](${draft.url})`);
  assert.equal(f.all("files.completeUploadExternal").length, 1);
  assert.equal(f.all("files.completeUploadExternal")[0].channel_id, "DPREVIEW");
  assert.equal(f.all("files.completeUploadExternal")[0].thread_ts, "123.456");
  assert.deepEqual(await f.files(), []);
  assert.equal(await db.query.chatStateCache.findFirst({ where: { keyPrefix: `openwaka:slack-review:${f.orgId}` } }), undefined);
  assert.equal((await readDoc({ userId: f.userId, docId: draft.docId })).doc.visibility, "team");
  await assert.rejects(readDoc({ docId: draft.docId }), /not_found/);
});

test("unverified self-DM file-only turns upload to the DM thread and clean up the probe message", async t => {
  const f = await fixture(t, "en", false, "DPREVIEW", true);
  await f.stage("summary.pdf");
  await f.settle();
  assert.deepEqual(f.buttons(), []);
  assert.equal(f.all("chat.delete").length, 1);
  assert.equal(f.all("files.completeUploadExternal").length, 1);
  assert.equal(f.all("files.completeUploadExternal")[0].channel_id, "DPREVIEW");
  assert.equal(f.all("files.completeUploadExternal")[0].thread_ts, "123.456");
  assert.deepEqual(await f.files(), []);
  assert.equal(await db.query.chatStateCache.findFirst({ where: { keyPrefix: `openwaka:slack-review:${f.orgId}` } }), undefined);
});

test("an unverified D-channel that is not the requester's own DM still requires preview approval", async t => {
  const f = await fixture(t, "en", false, "DOTHER", true);
  await f.stage("report.pdf");
  const draft = await f.doc();
  await f.reply("Other DM draft");
  await f.settle();
  f.privateOnly();
  assert.deepEqual(f.buttons().map(b => b.action_id), [post, reject]);
  assert.ok(await f.pending());
  await assert.rejects(readDoc({ docId: draft.docId }), /not_found/);
  await (await f.click(post)).finished;
  assert.deepEqual(f.publicAtPost, [draft.docId]);
  assert.equal(f.writes().length, 2);
  assert.equal(f.all("chat.delete").length, 1);
  assert.equal(f.all("files.delete").length, 1);
});

test("verified internal Slack replies wrap bare URLs next to Chinese punctuation as Markdown links", async t => {
  const url = "https://openwaka.ai/p/c9c087f6-f578-4bed-9a59-3de7e051a5ba";
  const raw = `报告做好了：${url}，Excel 明细也发给你了。`;
  const expected = `报告做好了：[${url}](${url})，Excel 明细也发给你了。`;

  const f = await fixture(t, "zh", false);
  await f.reply(raw);
  await f.settle();
  assert.deepEqual(f.posts, [expected]);
});

test("reviewed external Slack replies wrap bare URLs next to Chinese punctuation in preview and final post", async t => {
  const url = "https://openwaka.ai/p/c9c087f6-f578-4bed-9a59-3de7e051a5ba";
  const raw = `报告做好了：${url}，Excel 明细也发给你了。`;
  const expected = `报告做好了：[${url}](${url})，Excel 明细也发给你了。`;

  const f = await fixture(t, "zh", true);
  await f.reply(raw);
  await f.settle();
  assert.equal(f.blocks().find(b => b.type === "markdown")?.text, expected);
  await (await f.click(post)).finished;
  assert.equal(f.writes()[0]?.fields.markdown_text, expected);
});

test("Slack Connect previews allow only the internal requester, and a workspace pause blocks pending posts", async t => {
  const f = await fixture(t, "en", true, "CROOM", false, true);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  process.env.WAKA_FLAG_SLACK_EXTERNAL_UX = "off";
  await f.emit("turn.started");
  await f.reply("Draft");
  f.privateOnly();
  assert.equal(f.buttons()[0].text.text, "Post to #partners");
  await (await f.click(post, { user: "UPARTNER" })).finished;
  await (await f.click(reject, { user: "UPARTNER" })).finished;
  assert.ok(await f.pending());
  await db.update(tables.slackConnection).set({ allowExternalChannels: false })
    .where(eq(tables.slackConnection.organizationId, f.orgId));
  await (await f.click(post)).finished;
  f.privateOnly();
  assert.ok(await f.pending());
  assert.deepEqual(f.told(), ["Nothing was posted. Setall is paused in external Slack Connect channels for this workspace. Ask a team admin to turn it back on."],
    "only the requester is told why");
  f.room.unavailable = true;
  await (await f.click(post)).finished;
  assert.match(f.told().at(-1)!, /^Nothing was posted\. Slack didn't confirm who can see this channel\./);
  f.room.unavailable = "channel_not_found";
  await (await f.click(post)).finished;
  assert.match(f.told().at(-1)!, /^Nothing was posted\. Setall isn't in <#CROOM>\./);
  await (await f.click(reject)).finished;
  assert.equal(await f.pending(), undefined);
});

test("a draft whose automation was turned off says so when pressed and can still be rejected", async t => {
  const f = await fixture(t);
  await f.reply("Draft");
  const draft = (await f.pending())!;
  await db.update(tables.chatStateCache).set({ value: JSON.stringify({ ...JSON.parse(draft.value), eventRunId: randomUUID() }) })
    .where(eq(tables.chatStateCache.cacheKey, draft.cacheKey));
  await (await f.click(post)).finished;
  f.privateOnly();
  assert.match(f.told().join(), /^Nothing was posted\. The automation behind this draft is off or was changed\./);
  assert.ok(await f.pending());
  await (await f.click(reject)).finished;
  assert.deepEqual([await f.pending(), f.outcomes()], [undefined, ["Draft discarded. Nothing was posted."]]);
});

for (const [locale, hint] of [
  ["en", "I sent a draft to your DM with Setall. It's posted here only after you approve it."],
  ["zh", "草稿已发到你和 Setall 的私信，你确认后才会发到这里。"],
] as const) {
  test(`the requester is told in the thread where the draft went, without its content (${locale})`, async t => {
    const f = await fixture(t, locale);
    await f.reply("Confidential numbers");
    await f.settle();
    f.privateOnly();
    assert.equal(f.notices.length, 1);
    assert.ok(f.notices[0].text.startsWith(hint));
    assert.ok(f.notices[0].text.includes(`<${permalink}|`), "one press opens the card");
    assert.doesNotMatch(f.notices[0].text, /Confidential/);
  });
}

test("an admin can post a Slack Connect draft and switch the channel to direct posting from the review card", async t => {
  const f = await fixture(t, "en", true, "CROOM", false, true);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  process.env.BETTER_AUTH_URL = "https://waka.example.test/";
  await f.emit("turn.started");
  await f.reply("Draft");
  f.privateOnly();
  assert.deepEqual(f.buttons().map(b => b.action_id), [post, postAuto, reject]);
  assert.match(f.buttons()[1].confirm!.text.text, /in #partners without asking you first\. Email, automations and paid lookups still need approval/);
  await (await f.click(postAuto, { user: "UPARTNER" })).finished;
  assert.deepEqual(f.writes(), []);
  await (await f.click(postAuto)).finished;
  assert.equal(f.writes().length, 1);
  const saved = await db.query.slackChannelPolicy.findFirst({ where: { organizationId: f.orgId, slackChannelId: "CROOM" } });
  assert.deepEqual([saved?.threadReplyMode, saved?.newPostsMode, saved?.allowExternalPrompt, saved?.updatedByUserId],
    ["auto", "auto", false, f.userId]);
  const notice = f.all("chat.postMessage").at(-1)!;
  assert.equal(notice.channel, "DPREVIEW");
  assert.match(notice.text, /^Posted\. From now on Setall replies in <#CROOM> directly/);
  assert.match(notice.text, new RegExp(`<https://waka\\.example\\.test/channels\\?org=${f.orgId}\\|Chat apps>\\.$`));
});

test("a channel setting that could not be saved still links to the page that changes it", async t => {
  const f = await fixture(t, "en", true, "CROOM", false, true);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  process.env.BETTER_AUTH_URL = "https://waka.example.test";
  await f.emit("turn.started");
  await f.reply("Draft");
  t.mock.method(db, "transaction", async () => { throw new Error("unavailable"); });
  await (await f.click(postAuto)).finished;
  assert.match(f.all("chat.postMessage").at(-1)!.text, new RegExp(`didn't change.*<https://waka\\.example\\.test/channels\\?org=${f.orgId}\\|Chat apps>`));
});

test("a member demoted before clicking still posts the draft but keeps the review setting", async t => {
  const f = await fixture(t, "zh", true, "CROOM", false, true);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  await f.emit("turn.started");
  await f.reply("Draft");
  assert.equal(f.buttons()[1].text.text, "发送，以后这个群直接发");
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, f.memberId));
  await (await f.click(postAuto)).finished;
  assert.equal(f.writes().length, 1);
  assert.equal(await db.query.slackChannelPolicy.findFirst({ where: { organizationId: f.orgId } }), undefined);
  assert.match(f.all("chat.postMessage").at(-1)!.text, /只有团队管理员能改成直接发送/);
});

test("rooms reviewed for guests or an unverified audience never offer direct posting", async t => {
  const f = await fixture(t, "en", false, "CROOM", true, true);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  await f.emit("turn.started");
  await f.reply("Draft");
  assert.deepEqual(f.buttons().map(b => b.action_id), [post, reject]);
  assert.doesNotMatch(JSON.stringify(f.blocks()), /direct posting/);
});

test("members see which admins can turn on direct posting instead of the button", async t => {
  const f = await fixture(t, "en", true, "CROOM", false, true);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  const adminId = await makeTestUser();
  t.after(() => dropTestUsers([adminId]));
  await db.update(tables.user).set({ name: "Avery" }).where(eq(tables.user.id, adminId));
  await db.insert(tables.member).values({ id: "m-" + adminId, organizationId: f.orgId, userId: adminId, role: "admin" });
  await f.emit("turn.started");
  await f.reply("Draft");
  assert.deepEqual(f.buttons().map(b => b.action_id), [post, reject]);
  const notice = f.blocks().find(b => JSON.stringify(b).includes("Avery"));
  assert.ok(notice, "the review card names the admin");
  assert.equal((notice as { type: string }).type, "context");
  assert.match(JSON.stringify(notice), /To post directly, ask an admin \(Avery\) to change it in Chat apps → Slack\./);
});

test("automatic Slack Connect replies use the original thread without a review", async t => {
  const f = await fixture(t, "en", true, "CROOM", false, true);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: f.orgId, slackTeamId: f.ctx.slack.teamId, slackChannelId: "CROOM", threadReplyMode: "auto", newPostsMode: "auto",
  });
  await f.emit("turn.started");
  await f.reply("Direct reply for @Maya Lin");
  assert.equal(f.all("users.list").length, 1);
  assert.match(JSON.stringify([f.posts, f.writes()]), /@Maya Lin/);
  assert.equal(f.buttons().length, 0);
  assert.equal(f.posts.length + f.writes().length, 1);
});

for (const mode of ["preview", "auto"] as const) {
  test(`Slack Connect mentions resolve only internal members in this channel, and only after DM review approval (${mode})`, async t => {
    const f = await fixture(t, "en", true, "CROOM", false, true);
    process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
    const teamId = f.ctx.slack.teamId;
    const previous = globalThis.fetch;
    t.mock.method(globalThis, "fetch", async (input: Request | URL | string, init?: RequestInit) => {
      const op = new URL(input instanceof Request ? input.url : input).pathname.split("/").at(-1);
      if (op === "users.list") {
        return Response.json({
          ok: true,
          members: [
            { id: "UBOT", team_id: teamId, is_bot: true },
            { id: "ULISTENER", team_id: teamId, is_restricted: false, profile: { display_name: "Sam InRoom" } },
            { id: "UOTHER", team_id: teamId, is_restricted: false, profile: { display_name: "Maya OutRoom" } },
            { id: "USENDER", team_id: teamId, is_restricted: false },
          ],
        });
      }
      return previous(input, init);
    });
    await db.insert(tables.slackChannelPolicy).values({
      organizationId: f.orgId, slackTeamId: teamId, slackChannelId: "CROOM", threadReplyMode: mode, newPostsMode: mode,
    });
    await f.emit("turn.started");
    await f.reply("Update for @Sam InRoom and @Maya OutRoom [#sales · Nov 2](https://example.slack.com/archives/CSALES/p1699999990000001)");
    assert.doesNotMatch(JSON.stringify([f.posts, f.writes()]), /#sales|CSALES/);
    if (mode === "preview") {
      // DM preview must stay plain text so reviewing never pings teammates.
      assert.match(JSON.stringify(f.all("chat.postMessage")), /@Sam InRoom and @Maya OutRoom/);
      assert.doesNotMatch(JSON.stringify(f.all("chat.postMessage")), /<@ULISTENER>/);
      await (await f.click(post)).finished;
      const published = f.writes().at(-1)?.fields.markdown_text ?? "";
      assert.equal(published, "Update for <@ULISTENER> and @Maya OutRoom");
    } else {
      const posted = JSON.stringify([f.posts, f.writes()]);
      assert.match(posted, /Update for <@ULISTENER> and @Maya OutRoom/);
    }
  });
}

for (const role of ["member", "admin"]) {
  test(`where Slack Connect replies need no review, only the ${role} who asked learns that credits ran out`, async t => {
    const f = await fixture(t, "en", true, "CROOM", false, true);
    process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
    process.env.WAKA_BILLING = "1";
    const adminId = await makeTestUser();
    t.after(() => dropTestUsers([adminId]));
    await db.update(tables.user).set({ name: "Avery" }).where(eq(tables.user.id, adminId));
    await db.insert(tables.member).values({ id: "m-" + adminId, organizationId: f.orgId, userId: adminId, role: "admin" });
    await db.update(tables.member).set({ role }).where(eq(tables.member.id, f.memberId));
    await db.insert(tables.slackChannelPolicy).values({
      organizationId: f.orgId, slackTeamId: f.ctx.slack.teamId, slackChannelId: "CROOM", threadReplyMode: "auto", newPostsMode: "auto",
    });
    await f.emit("turn.started");
    await f.settle("cancelled");
    f.privateOnly();
    assert.equal(f.notices.length, 1);
    assert.match(f.notices[0].text, role === "admin" ? /out of credits\. Go to <https?:\/\/[^|>]+\/billing\?org=[^|>]+\|Billing>/ : /out of credits.*\(.*Avery.*\)/);
  });
}

for (const mode of ["auto", "preview", "paused"]) {
  test(`scheduled Slack Connect posts respect the new posts setting (${mode})`, async t => {
    const f = await fixture(t, "en", true, "CROOM", false, true);
    f.room.members.push("USENDER");
    process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
    const { channelId, threadTs, teamId } = f.ctx.slack;
    const threadId = channelId + ":" + threadTs;
    const chat = await ensureChat({ organizationId: f.orgId, platform: "slack", channelId: threadId, threadRootId: f.memberId, chatType: "group" });
    const segment = { organizationId: f.orgId, turnId: randomUUID(), chatId: chat.id, parts: [] };
    const scheduledSegmentId = randomUUID();
    await db.insert(tables.message).values({ ...segment, id: segment.turnId, role: "user", createdByUserId: f.userId });
    await db.insert(tables.message).values({ ...segment, id: scheduledSegmentId, role: "assistant", status: "unknown" });
    await db.insert(tables.slackChannelPolicy).values({ organizationId: f.orgId, slackTeamId: teamId,
      slackChannelId: channelId, allowExternalPrompt: mode === "preview", newPostsMode: mode === "paused" ? "auto" : mode, threadReplyMode: "auto" });
    if (mode === "paused") await db.update(tables.slackConnection).set({ allowExternalChannels: false })
      .where(eq(tables.slackConnection.organizationId, f.orgId));
    const current = memberAuth("waka-slack", { orgId: f.orgId, memberId: null, userId: null }, {
      scheduledVisibility: "org", scheduledRecipientMemberId: f.memberId, scheduledOccurrenceId: randomUUID(),
      scheduledSegmentId, threadId, slackTeamId: teamId,
    });
    f.tool.session.auth.current = current;
    f.tool.session.auth.initiator = current;
    await f.emit("turn.started");
    if (mode === "preview") await f.stage();
    await f.reply("Team digest for @Maya Lin");
    await f.settle();
    assert.equal(f.all("users.list").length, mode === "auto" ? 1 : 0);
    const row = await db.query.message.findFirst({ where: { id: scheduledSegmentId } });
    assert.equal(row?.error, mode === "paused" ? "slack_external_paused" : null);
    assert.equal(row?.status, mode === "paused" ? "failed" : "done");
    if (mode === "auto") {
      assert.equal(f.buttons().length, 0);
      assert.equal(f.posts.length + f.writes().length, 1);
    } else if (mode === "preview") {
      f.privateOnly();
      assert.equal(f.all("chat.postMessage")[0].channel, "USENDER");
      assert.deepEqual(f.notices, [], "nobody asked in the channel");
      assert.equal(f.buttons()[0].text.text, "Post to #partners");
      await (await f.click(post)).finished;
      assert.equal(f.writes().length, 2);
      assert.equal(f.writes()[0].fields.thread_ts, threadTs);
      assert.equal(f.writes()[1].fields.channel_id, channelId);
    } else {
      f.privateOnly();
      assert.equal(f.buttons().length, 0);
    }
  });
}

test("external Slack requests can create a Doc without a member preview", async t => {
  const f = await fixture(t, "en", true, "CROOM", false, true);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  const { channelId, threadTs, teamId } = f.ctx.slack;
  await db.insert(tables.slackChannelPolicy).values({ organizationId: f.orgId, slackTeamId: teamId,
    slackChannelId: channelId, allowExternalPrompt: true, threadReplyMode: "auto" });
  const current = memberAuth("waka-slack", { orgId: f.orgId, memberId: null, userId: null }, {
    slackThreadId: channelId + ":" + threadTs, slackTeamId: teamId, slackUserId: "UPARTNER", slackExternalSender: "true",
  });
  f.tool.session.auth.current = current;
  f.tool.session.auth.initiator = current;
  await f.emit("turn.started");
  await f.doc();
  assert.equal(f.buttons().length, 0);
});

for (const mode of ["auto", "preview", "paused", "revoked"]) {
  test(`a team-owned Slack Connect task checks the live installation and policy before delivery (${mode})`, async t => {
    const f = await fixture(t, "en", true, "CROOM", false, true);
    const organizationId = f.orgId;
    process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = organizationId;
    const { channelId, threadTs, teamId } = f.ctx.slack;
    const connection = await db.query.slackConnection.findFirst({ where: { organizationId } });
    assert.ok(connection);
    const chat = await ensureChat({ organizationId, platform: "slack", channelId: channelId + ":" + threadTs,
      threadRootId: connection.id, chatType: "group" });
    const [policy] = await db.insert(tables.slackChannelPolicy).values({ organizationId, slackTeamId: teamId,
      slackChannelId: channelId, allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "auto" }).returning();
    const at = new Date(Date.now() - 60_000);
    const reminder = await createReminder({ organizationId, createdByUserId: null, chatId: chat.id, title: "Digest",
      instruction: "Check updates", visibility: "org", timeZone: "UTC", schedule: { kind: "once", at: at.toISOString().slice(0, 16) },
      now: new Date(at.getTime() - 60_000) });
    const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
    await dispatchDueReminders(async job => { jobs.push(job); }, undefined, { reminderIds: [reminder.id] });
    assert.equal(jobs.length, 1);
    const { auth } = jobs[0];
    assert.equal(auth.principalType, "service");
    assert.equal(auth.principalId, organizationId);
    assert.ok(!("scheduledRecipientMemberId" in auth.attributes));
    f.tool.session.auth.current = auth;
    f.tool.session.auth.initiator = auth;
    const { abortSignal, session } = f.tool;
    assert.equal(await memoryGrant("organization", session.auth, abortSignal), undefined);
    assert.equal(await memoryGrant("personal", session.auth, abortSignal), undefined);
    assert.equal((await memoryGrant("task", session.auth, abortSignal))?.writable, true);
    await f.emit("turn.started");
    if (mode === "paused") await db.update(tables.slackConnection).set({ allowExternalChannels: false })
      .where(eq(tables.slackConnection.id, connection.id));
    if (mode === "preview") await db.update(tables.slackChannelPolicy).set({ newPostsMode: "preview" })
      .where(eq(tables.slackChannelPolicy.id, policy.id));
    if (mode === "revoked") await db.update(tables.slackChannelPolicy).set({ allowExternalPrompt: false })
      .where(eq(tables.slackChannelPolicy.id, policy.id));
    await f.reply("Team digest");
    await f.settle();
    const segment = await db.query.message.findFirst({ where: { id: String(Reflect.get(auth.attributes, "scheduledSegmentId")) } });
    assert.equal(segment?.error, mode === "paused" ? "slack_external_paused" : mode === "preview" ? "slack_preview_requires_member" :
      mode === "revoked" ? "slack_task_audience_unavailable" : null);
    assert.equal(segment?.status, mode === "auto" ? "done" : "failed");
    assert.equal(f.buttons().length, 0);
    const saved = mode !== "auto";
    assert.equal(refusedResultOf(segment?.parts), saved ? "Team digest" : undefined);
    if (mode === "auto") assert.equal(f.posts.length + f.writes().length, 1);
    else f.privateOnly();
    if (!saved) return;
    const { scheduledOccurrenceId: runId } = auth.attributes as Record<string, string>;
    const listed = await getReminderDetailForOrg({ organizationId, userId: f.userId, role: "admin" }, reminder.id);
    assert.equal(listed?.runs[0]?.reason, segment?.error);
    assert.equal(!!listed?.runs[0]?.canResend, mode !== "preview", "without a member who can review the draft it would fail again");
    // Task memory records this when the turn starts.
    await recordRunAudience(segment!.turnId!, organizationId, { visibility: "org", platform: "slack", audience: "external", chatId: chat.id });
    await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
    const resend = () => resendResult({ organizationId, userId: f.userId, role: "admin" }, reminder.id, runId!);
    assert.deepEqual(await resend(), { ok: false, error: "channel_not_connected" });
    f.privateOnly();
    const kept = await db.query.message.findFirst({ where: { id: segment!.id } });
    assert.deepEqual([kept?.error, kept?.finishedAt], [segment?.error, segment?.finishedAt], "the reason and the length of the run stay");
    await db.update(tables.slackConnection).set({ allowExternalChannels: true }).where(eq(tables.slackConnection.id, connection.id));
    await db.update(tables.slackChannelPolicy).set({ allowExternalPrompt: true, newPostsMode: "auto" }).where(eq(tables.slackChannelPolicy.id, policy.id));
    assert.deepEqual(await resend(), { ok: true, status: "delivered" });
    assert.deepEqual((await db.query.message.findFirst({ where: { id: segment!.id } }))?.finishedAt, segment?.finishedAt);
    assert.equal((await resend()).ok, false);
    assert.equal(f.posts.length + f.writes().length, 1);
  });
}

/** Starts a run of the member's one-time or `recurring` task in the channel. Without `newPostsMode` the channel has no policy of its own. */
async function startChannelTask(f: Awaited<ReturnType<typeof fixture>>, newPostsMode?: "auto" | "preview", recurring = false) {
  f.room.members.push("USENDER");
  const { channelId, threadTs, teamId } = f.ctx.slack;
  const chat = await ensureChat({ organizationId: f.orgId, platform: "slack", channelId: channelId + ":" + threadTs, threadRootId: f.memberId, chatType: "group" });
  if (newPostsMode) await db.insert(tables.slackChannelPolicy).values({ organizationId: f.orgId, slackTeamId: teamId,
    slackChannelId: channelId, newPostsMode, threadReplyMode: "auto" });
  const at = new Date(Date.now() - 60_000);
  const start = at.toISOString().slice(0, 16);
  const reminder = await createReminder({ organizationId: f.orgId, createdByUserId: f.userId, chatId: chat.id, title: "Digest",
    instruction: "Check updates", visibility: "org", timeZone: "UTC", schedule: recurring ? { kind: "interval", everyMinutes: 60, start } : { kind: "once", at: start },
    now: new Date(at.getTime() - 60_000) });
  const jobs: Parameters<Parameters<typeof dispatchDueReminders>[0]>[0][] = [];
  await dispatchDueReminders(async job => { jobs.push(job); }, undefined, { reminderIds: [reminder.id] });
  const { auth } = jobs[0]!;
  f.tool.session.auth.current = auth;
  f.tool.session.auth.initiator = auth;
  await f.emit("turn.started");
  return { auth, reminder };
}

for (const audience of ["external", "internal"]) {
  test(`a channel task that ran out of credits names the admins only inside the team (${audience})`, async t => {
    const external = audience === "external";
    const f = await fixture(t, "en", external, "CROOM", false, true);
    process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
    await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
    const { name } = (await db.query.user.findFirst({ where: { id: f.userId } }))!;
    await startChannelTask(f, external ? "auto" : undefined);
    await f.emit("turn.settled", { outcome: "failed", error: { code: "credits_exhausted" } });
    const notice = JSON.stringify([f.posts, f.writes()]);
    assert.match(notice, /out of credits/);
    assert.equal(notice.includes(name), !external);
  });
}

/** Every notice that reaches the creator's own DM. */
function creatorDms(t: TestContext) {
  const dms: string[] = [];
  const { fetch } = globalThis;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const operation = String(input instanceof Request ? input.url : input).split("/").at(-1);
    if (operation === "conversations.open") return Response.json({ ok: true, channel: { id: "DCREATOR" } });
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body)));
    if (operation === "chat.postMessage" && fields.channel === "DCREATOR") dms.push(fields.text!);
    return fetch(input, init);
  });
  return dms;
}

/** Slack's answer once the first message of the thread was deleted. */
function deleteThread(f: Awaited<ReturnType<typeof fixture>>) {
  f.ctx.slack.request = async (operation?: string) => operation === "chat.getPermalink" ? { ok: false, error: "message_not_found" } : { ok: true };
}

for (const [failure, cause] of [
  ["archived", "<#CROOM> is archived"], ["paused", "an admin paused Setall in channels with people from outside"],
  ["preview", "I couldn’t send you the draft for <#CROOM> to approve"], ["thread", "the thread it replies to in <#CROOM> was deleted"],
  ["unanswered", "Slack didn’t answer when I checked who can read <#CROOM>"],
] as const) {
  test(`a member's channel task that ran but could not deliver tells them why in their DM (${failure})`, async t => {
    const internal = ["archived", "thread", "unanswered"].includes(failure);
    const f = await fixture(t, "en", !internal, "CROOM", false, true);
    process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
    const { channelId } = f.ctx.slack;
    const recurring = failure === "archived";
    const { auth, reminder } = await startChannelTask(f, internal ? undefined : failure === "preview" ? "preview" : "auto", recurring);
    const dms = creatorDms(t);
    if (failure === "archived") {
      f.room.archived = true;
      f.ctx.thread.post = async () => {
        await globalThis.fetch("https://slack.com/api/chat.postMessage", { method: "POST", body: new URLSearchParams({ channel: channelId }) });
        recordSlackReplyPart("chat.postMessage", { ok: false, error: "is_archived" });
        throw new Error("is_archived");
      };
    }
    if (failure === "paused") await db.update(tables.slackConnection).set({ allowExternalChannels: false })
      .where(eq(tables.slackConnection.organizationId, f.orgId));
    if (failure === "preview") f.failNext("chat.postMessage");
    if (failure === "thread") deleteThread(f);
    if (failure === "unanswered") f.room.unavailable = "ratelimited";
    await f.reply("Team digest");
    await f.settle();
    const { scheduledSegmentId, scheduledOccurrenceId } = auth.attributes as Record<string, string>;
    const segment = await db.query.message.findFirst({ where: { id: scheduledSegmentId } });
    assert.equal(segment?.status, "failed");
    assert.equal(refusedResultOf(segment.parts), "Team digest");
    assert.equal(dms.length, 1);
    const [about, link] = dms[0]!.split("\n\n");
    assert.equal(about, `“Digest” ran, but I couldn’t post the result because ${cause}. The result is saved.` +
      (recurring ? " To get the results here from now on, reply “Send Digest here”." : ""), "a one-time task has no later results to move");
    assert.match(link!, new RegExp(`^<https?://[^|]+/reminders/${reminder.id}\\?tab=runs&run=${scheduledOccurrenceId}&org=${f.orgId}\\|View this run>$`));
  });
}

test("a channel task that failed in a deleted thread tells its creator in their DM", async t => {
  const f = await fixture(t, "en", false, "CROOM", false, true);
  await startChannelTask(f);
  const dms = creatorDms(t);
  deleteThread(f);
  await f.emit("turn.settled", { outcome: "failed", error: { code: "credits_exhausted" } });
  assert.deepEqual(f.posts, []);
  assert.equal(dms.length, 1);
  assert.match(dms[0]!, /out of credits/);
});

test("sending a result again whose draft never arrived sends the creator a new draft", async t => {
  const f = await fixture(t, "en", true, "CROOM", false, true);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  const { auth, reminder } = await startChannelTask(f, "preview");
  creatorDms(t);
  f.failNext("chat.postMessage");
  await f.reply("Team digest");
  await f.settle();
  const { scheduledSegmentId, scheduledOccurrenceId } = auth.attributes as Record<string, string>;
  const segment = () => db.query.message.findFirst({ where: { id: scheduledSegmentId }, columns: { status: true, error: true, parts: true } });
  const resend = () => resendResult({ organizationId: f.orgId, userId: f.userId, role: "member" }, reminder.id, scheduledOccurrenceId!);
  f.failNext("chat.postMessage");
  assert.deepEqual(await resend(), { ok: true, status: "failed" });
  assert.equal(refusedResultOf((await segment())!.parts), "Team digest", "the result stays saved while no draft arrives");
  assert.deepEqual(await resend(), { ok: true, status: "awaiting_approval" });
  assert.deepEqual(await segment(), { status: "done", error: null, parts: [] });
  f.privateOnly();
  assert.doesNotMatch(f.all("chat.postMessage").at(-1)!.blocks, /attachments/);
  await (await f.click(post)).finished;
  assert.equal(f.writes().length, 1);
  assert.match(f.writes()[0].fields.markdown_text, /^Team digest/);
});

for (const [locale, notice, card] of [
  ["en", "The text is saved, but the attachments aren’t. To get them, run the task again.", "The attachments weren't saved. To get them, run the task again."],
  ["zh", "文字已保存，附件没有保存，需要的话请重新运行任务。", "附件没有保存，需要的话请重新运行任务。"],
  ["pt-BR", "O texto está salvo, mas os anexos não.", "Os anexos não foram salvos."],
  ["de", "Der Text ist gespeichert, die Anhänge sind es nicht.", "Die Anhänge wurden nicht gespeichert."],
] as const) {
  test(`a draft that never arrived says its attachments are gone, and so does the one sent again (${locale})`, async t => {
    const f = await fixture(t, locale, true, "CROOM", false, true);
    process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
    const { auth, reminder } = await startChannelTask(f, "preview");
    const dms = creatorDms(t);
    await f.stage();
    f.failNext("chat.postMessage");
    await f.reply("Team digest");
    await f.settle();
    assert.equal(dms.length, 1);
    assert.ok(dms[0]!.includes(notice), dms[0]);
    const resend = () => resendResult({ organizationId: f.orgId, userId: f.userId, role: "member" }, reminder.id, String(Reflect.get(auth.attributes, "scheduledOccurrenceId")));
    f.failNext("chat.postMessage");
    assert.deepEqual(await resend(), { ok: true, status: "failed" });
    assert.deepEqual(await resend(), { ok: true, status: "awaiting_approval" });
    const draft = f.all("chat.postMessage").at(-1)!;
    assert.ok(draft.text.startsWith(card), "the loss is still known after a second draft that did not arrive");
    assert.ok(draft.blocks.includes(card));
  });
}

test("a result sent again to a group DM with outsiders can be posted from its draft", async t => {
  const f = await fixture(t, "en", true, "GROOM", false, true);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  f.room.joined = false; // Slack reports no membership for a group DM.
  const { auth, reminder } = await startChannelTask(f, "preview");
  creatorDms(t);
  f.failNext("chat.postMessage");
  await f.reply("Team digest");
  await f.settle();
  assert.deepEqual(await resendResult({ organizationId: f.orgId, userId: f.userId, role: "member" }, reminder.id,
    String(Reflect.get(auth.attributes, "scheduledOccurrenceId"))), { ok: true, status: "awaiting_approval" });
  await (await f.click(post)).finished;
  assert.deepEqual(f.told(), []);
  assert.deepEqual(f.writes().map(({ fields }) => [fields.channel, fields.thread_ts, fields.markdown_text]), [["GROOM", "123.456", "Team digest"]]);
});

test("Slack reasoning and narration content.completed events reuse turn.started audience while final replies still check live", async t => {
  const f = await fixture(t, "en", false, "CINTERNAL");
  const infoCallsBefore = f.all("conversations.info").length;
  const usersListBefore = f.all("users.list").length;
  assert.equal(infoCallsBefore, 1);
  assert.equal(usersListBefore, 1);

  await f.emit("content.completed", { kind: "reasoning", runId: "r1", value: "Thinking about tools" });
  await f.emit("content.completed", { kind: "text", phase: "narration", runId: "r1", value: "Checking data" });
  await f.emit("content.completed", { kind: "text", phase: "reply", runId: "r1", value: "" });
  assert.equal(f.all("conversations.info").length, infoCallsBefore);
  assert.equal(f.all("users.list").length, usersListBefore);

  // A cut-off generation never posts, even internally. The final reply still checks the live audience.
  await f.emit("content.completed", { kind: "text", phase: "reply", runId: "r1", value: "partial", interrupted: true });
  assert.equal(f.posts.length + f.writes().length, 0);
  f.room.external = true;
  await f.reply("Final team reply");
  await f.settle();
  assert.ok(f.all("conversations.info").length > infoCallsBefore);
  f.privateOnly();
});

test("internal members' tool approvals in auto-post Slack Connect channels always go to DM and never fall back to the channel", async t => {
  const f = await fixture(t, "en", true, "CROOM", false, true);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: f.orgId, slackTeamId: f.tool.channel.metadata.teamId, slackChannelId: "CROOM",
    allowExternalPrompt: false, threadReplyMode: "auto", newPostsMode: "auto",
  });
  await f.emit("turn.started");
  assert.equal(f.ctx.state.wakaExternal, false);
  assert.equal(f.ctx.state.wakaPrivateApprovals, true);
  f.ctx.state.triggeringMessageTs = "123.789";

  // 1. DM succeeds: card opens and settles in DM, thread gets only an ephemeral pointer.
  const calls: [string, Record<string, unknown>][] = [];
  t.mock.method(f.ctx.slack, "request", async (op: string, body: Record<string, unknown>) => {
    calls.push([op, body]);
    if (op === "conversations.open") return { ok: true, channel: { id: "DDM" } };
    if (op === "chat.getPermalink") return { ok: true, permalink };
    return { ok: true, channel: "DDM", ts: body.blocks ? "2.0" : "1.0" };
  });
  await f.emit("interaction.opened", approval);
  const [card] = f.ctx.state.interactionCards;
  assert.equal(card.destination, "direct-message");
  assert.equal(card.channelId, "DDM");
  assert.equal(f.posts.length, 0, "no public approval or announcement in external channel");
  assert.equal(f.notices.length, 1);
  assert.equal(f.notices[0]?.user, "USENDER");
  await f.emit("interaction.settled", { interactionId: approval.interactionId, outcome: "accepted" });
  f.privateOnly();

  // 2. DM fails: rolls back and rejects without falling back to posting in the external channel.
  t.mock.method(f.ctx.slack, "request", async (op: string) => {
    if (op === "conversations.open") return { ok: false, error: "cannot_dm_bot" };
    return { ok: true };
  });
  await assert.rejects(f.emit("interaction.opened", { ...approval, interactionId: "tool-approval-fail" }), /cannot_dm_bot/);
  assert.equal(f.posts.length, 0, "DM failure must never fall back to external channel");
  f.privateOnly();
});

test("external participants' tool approvals in open Slack Connect channels stay in the channel thread", async t => {
  const f = await fixture(t, "en", true, "CROOM", false, true);
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = f.orgId;
  const { teamId } = f.tool.channel.metadata;
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: f.orgId, slackTeamId: teamId, slackChannelId: "CROOM",
    allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "preview",
  });
  const extAuth = memberAuth("waka-slack", { orgId: f.orgId, userId: null, memberId: null }, {
    slackTeamId: teamId, slackUserId: "UPARTNER", slackThreadId: "CROOM:123.456", slackExternalSender: "true",
  });
  f.tool.session.auth.current = extAuth;
  f.tool.session.auth.initiator = extAuth;
  f.ctx.state.triggeringUserId = "UPARTNER";
  await f.emit("turn.started");
  assert.equal(f.ctx.state.wakaExternal, false);
  assert.equal(f.ctx.state.wakaPrivateApprovals, false);

  await f.emit("interaction.opened", approval);
  const [card] = f.ctx.state.interactionCards;
  assert.equal(card.destination, "thread");
  assert.equal(card.channelId, "CROOM");
  assert.equal(f.posts.length, 1);
  assert.deepEqual(f.notices, []);
});
