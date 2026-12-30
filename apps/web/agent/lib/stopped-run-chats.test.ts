import { createReminder, db, ensureChat, QUIET_TASK_PREFIX, requireRow, tables, telegramThreadId, whatsappThreadId } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import type { SessionAuthContext } from "eve/context";
import assert from "node:assert/strict";
import { createHmac, randomInt, randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { after, before, test, type TestContext } from "node:test";

import { APPROVAL_COPY } from "@waka/protocol/approval-copy";
import { withDetails } from "@waka/protocol/approval-details";
import { heldForDetails, rememberConnectorTarget } from "../../lib/connector-approval-target";
import { telegramWebhookSecret } from "../../lib/telegram-bot";
import { eveInteractions } from "./eve-interaction-fixture";
import { noteTeamsQuestion } from "./teams-activity";
import { teamsDestination } from "./teams-scheduled";
import { rememberTeamsRoom } from "./teams-rooms";
import { recordTeamsPost, teamsChannelHost } from "./teams-history";
import { teamsMembership } from "./teams-member";
import { teamsMessaging } from "./teams-messaging";
import telegram from "../channels/telegram";
import { closeScheduledBudget, showScheduledBudget } from "./scheduled-budget";
import { dispatchDueReminders } from "./scheduled-run";
import { recordScheduledOutcome } from "./scheduled-result";
import { turnMark } from "./turn-limits";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { SessionKey } = requireEve("#context/keys.js");
const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");

const PHONE = "10000009", LINE = "+14155550109", SECRET = Buffer.from("stopped-run-secret");
const orgId = randomUUID(), tenant = randomUUID(), connectionId = randomUUID();
const serviceUrl = "https://smba.trafficmanager.net/emea/", graph = "https://graph.example.test", linq = "https://linq.example.test";
const person = (name: string, role: string) => {
  const id = randomUUID(), email = id + "@example.test";
  return { name, role, userId: id, memberId: id, email, wa: `5511${randomInt(100_000_000, 1_000_000_000)}`, tg: randomInt(1e8, 1e9),
    handle: `+1415${randomInt(1_000_000, 10_000_000)}`, chat: randomUUID(), teams: { id: "29:" + id, aadObjectId: randomUUID(), name, email, userPrincipalName: email, tenantId: tenant, userRole: "user" } };
};
type Person = ReturnType<typeof person>;
const ana = person("Ana", "member"), bob = person("Bob", "admin");
const savedEnv = { ...process.env }, savedFetch = globalThis.fetch;

/** What the apps were asked to show, newest last. */
const posts: { id: string; text: string; template?: true }[] = [];
let windowClosed = false;
/** Runs before an app takes a message, with all of its content. */
let taking: ((body: string) => Promise<void>) | undefined;
let hook: ReturnType<typeof registerHooks>;

async function apps(input: string | URL | Request, init?: RequestInit) {
  const request = input instanceof Request ? input : new Request(input, init);
  const { hostname, pathname } = new URL(request.url);
  if (hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
  if (hostname === "graph.microsoft.com") return new Response(null, { status: 404 });
  const roster = [ana, bob].map(({ teams }) => teams);
  if (pathname.endsWith("/pagedmembers")) return Response.json({ members: roster });
  if (pathname.endsWith("/members")) return Response.json(roster);
  if (pathname.includes("/members/")) return Response.json(roster.find(({ id }) => decodeURIComponent(pathname).endsWith("/" + id)));
  const body = await request.json().catch(() => ({}));
  if (body.type === "typing" || body.status || body.typing_indicator || !JSON.stringify(body).includes("text")) return Response.json({ ok: true, result: true, success: true });
  if (hostname === new URL(graph).hostname && body.type !== "template" && windowClosed) return Response.json({ error: { code: 131047, message: "closed" } }, { status: 400 });
  await taking?.(JSON.stringify(body));
  const id = String(posts.length + 1), text = body.text?.body ?? body.message?.parts?.map((part: { value?: string }) => part.value).join("") ?? body.text ?? "";
  posts.push({ id, text, ...(body.type === "template" && { template: true }) });
  return Response.json({ id, ok: true, result: { message_id: Number(id), chat: { id: 1, type: "private" } }, messages: [{ id: "wamid." + id }],
    chat_id: "chat", message: { id, parts: [], created_at: new Date().toISOString() } });
}

before(async () => {
  // tsx loads the channels as CommonJS. Chat SDK exposes only its import condition.
  hook = registerHooks({
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
        return next(specifier, { ...context, conditions: [...context.conditions, "import"] });
      }
    },
  });
  // For the same reason the channel and `await import()` each get their own copy of the adapter's error class.
  const { WhatsAppApiError } = await import("@chat-adapter/whatsapp");
  Object.defineProperty(WhatsAppApiError, Symbol.hasInstance, { value: (error?: Error) => error?.name === WhatsAppApiError.name });
  globalThis.fetch = apps as typeof fetch;
  Object.assign(process.env, {
    BETTER_AUTH_URL: "https://waka.example", BETTER_AUTH_SECRET: "fixture", CHANNEL_SECRET_KEY: randomUUID(),
    TELEGRAM_BOT_TOKEN: "123:test",
    WHATSAPP_PHONE_NUMBER_ID: PHONE, WHATSAPP_DISPLAY_NUMBER: "15550001111", WHATSAPP_ACCESS_TOKEN: "test", WHATSAPP_APP_SECRET: "secret",
    WHATSAPP_VERIFY_TOKEN: "test", WHATSAPP_SCHEDULED_TEMPLATE: "scheduled_task_ready", WHATSAPP_AI_REGION_RESTRICTION: "false", WHATSAPP_API_URL: graph,
    LINQ_API_KEY: "test", LINQ_WEBHOOK_SECRET: "whsec_" + SECRET.toString("base64"), LINQ_PHONE_NUMBER: LINE, LINQ_API_BASE_URL: linq,
    WAKA_FLAG_TEAMS_CHANNEL: orgId, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(),
  });
  await db.insert(tables.organization).values({ id: orgId, name: "Shop", slug: orgId });
  await db.insert(tables.teamsConnection).values({ id: connectionId, organizationId: orgId, teamsTenantId: tenant, botId: "bot", serviceUrl,
    createdAt: new Date(Date.now() - 86_400_000) });
  for (const { userId, memberId, name, email, role, wa, tg, handle, chat } of [ana, bob]) {
    const boundAt = new Date();
    await db.insert(tables.user).values({ id: userId, name, email, emailVerified: true });
    await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role });
    await db.insert(tables.whatsappBinding).values({ memberId, waUserId: wa, boundAt, teamNumber: "15550001111" });
    await db.insert(tables.telegramBinding).values({ memberId, telegramUserId: String(tg), boundAt });
    await db.insert(tables.imessageBinding).values({ memberId, handle, threadId: "linq:" + chat, line: LINE, boundAt });
  }
});

after(async () => {
  await (await (await import("../channels/whatsapp")).configuredWhatsapp())?.state.disconnect();
  await (await (await import("../channels/imessage")).configuredImessage())?.state.disconnect();
  hook.deregister();
  process.env = savedEnv;
  globalThis.fetch = savedFetch;
  await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + orgId));
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(inArray(tables.user.id, [ana.userId, bob.userId]));
  await db.$client.end();
});

type Options = { auth: SessionAuthContext; context?: string[]; turnPolicy?: unknown; idempotencyKey?: string; state?: object };
type Adapter = Record<"turn.settled" | "content.completed", (event: object, ctx: object) => Promise<void>>;
/** `at`: when the person wrote it. By default just after everything Waka posted. */
type Said = { id?: string; at?: number; room?: Room | null; mention?: boolean };
type Room = { id: string; type: "groupChat" | "channel"; root?: string };
type App = {
  chat(room?: Room): { channelId: string; chatType: "p2p" | "group" };
  adapter(): Promise<{ adapter: Adapter; ctx: object }>;
  request(from: Person, text: string, said: Required<Pick<Said, "at" | "id">> & Said): Request;
  route(): Promise<{ handler: (request: Request, args: never) => Promise<Response> }>;
};

const teams = teamsMessaging({ credentials: { webhookVerifier: () => true, tokenProvider: () => "fixture" } });
const post = (routes: readonly { method?: string; transport?: string }[]) => routes.find((route) => route.method === "POST" && route.transport !== "websocket") as never;
const signature = (key: string | Buffer, body: string, encoding: "hex" | "base64") => createHmac("sha256", key).update(body).digest(encoding);

const APPS: Record<"telegram" | "whatsapp" | "imessage" | "teams", (room?: Room) => App> = {
  telegram: () => ({
    chat: () => ({ channelId: telegramThreadId(String(ana.tg)), chatType: "p2p" }),
    adapter: async () => {
      const adapter = Reflect.get(telegram, "adapter");
      const state = { ...adapter.state, chatId: String(ana.tg), chatType: "private" };
      return { adapter, ctx: { ...adapter.createAdapterContext({ state }), state } };
    },
    request: ({ tg }, text, { at, id }) => new Request("https://waka.example/eve/v1/telegram", {
      method: "POST", headers: { "x-telegram-bot-api-secret-token": telegramWebhookSecret()! },
      body: JSON.stringify({ update_id: Number(id), message: { message_id: Number(id), date: Math.floor(at / 1000), text,
        from: { id: tg, is_bot: false, first_name: "A" }, chat: { type: "private", id: tg } } }),
    }),
    route: async () => post(telegram.routes),
  }),
  whatsapp: () => ({
    chat: () => ({ channelId: whatsappThreadId(PHONE, ana.wa), chatType: "p2p" }),
    adapter: async () => ({ adapter: Reflect.get((await (await import("../channels/whatsapp")).configuredWhatsapp())!.channel, "adapter"),
      ctx: { thread: { id: whatsappThreadId(PHONE, ana.wa) }, state: {} } }),
    request: ({ wa }, text, { at, id }) => whatsappWebhook({ contacts: [{ wa_id: wa, profile: { name: "A" } }],
      messages: [{ from: wa, id, timestamp: String(Math.floor(at / 1000)), type: "text", text: { body: text } }] }),
    route: async () => post((await import("../channels/whatsapp")).default.routes),
  }),
  imessage: () => ({
    chat: () => ({ channelId: "linq:" + ana.chat, chatType: "p2p" }),
    adapter: async () => ({ adapter: Reflect.get((await (await import("../channels/imessage")).configuredImessage())!.channel, "adapter"),
      ctx: { thread: { id: "linq:" + ana.chat }, state: {} } }),
    request({ handle, chat }, text, { at, id }) {
      const line = { id: randomUUID(), handle: LINE, is_me: true, service: "iMessage" };
      const body = JSON.stringify({ api_version: "v3", event_type: "message.received", event_id: randomUUID(), created_at: new Date().toISOString(), data: {
        id, direction: "inbound", service: "iMessage", sent_at: new Date(at).toISOString(), chat: { id: chat, is_group: false, owner_handle: line },
        sender_handle: { id: randomUUID(), handle, is_me: false, service: "iMessage" }, parts: [{ type: "text", value: text }] } });
      const stamp = String(Math.floor(Date.now() / 1000));
      return new Request("https://waka.example/eve/v1/imessage", { method: "POST", body, headers: {
        "webhook-id": id, "webhook-timestamp": stamp, "webhook-signature": "v1," + signature(SECRET, `${id}.${stamp}.${body}`, "base64") } });
    },
    route: async () => post((await import("../channels/imessage")).channel.routes),
  }),
  teams: (room) => ({
    chat: () => {
      const { channelId, chatType } = teamsDestination({ teamsConnectionId: connectionId, teamsTenantId: tenant, teamsUserId: ana.teams.id, teamsAadObjectId: ana.teams.aadObjectId,
        teamsConversationType: room?.type ?? "personal", teamsConversationId: room?.id ?? "dm-" + ana.userId, teamsReplyToId: room?.root ?? "" }, true)!;
      return { channelId, chatType };
    },
    adapter: async () => {
      const adapter = Reflect.get(teams, "adapter");
      const state = { ...adapter.state, bot: { id: "bot" }, conversationId: room?.id ?? "dm-" + ana.userId, conversationType: room?.type ?? "personal",
        replyToActivityId: room?.root ?? null, serviceUrl, tenantId: tenant };
      return { adapter, ctx: { ...adapter.createAdapterContext({ state }) } };
    },
    request: (from, text, { at, id, room: other = room, mention = !!other }) => new Request("https://waka.example/eve/v1/teams", { method: "POST", body: JSON.stringify({
      type: "message", id, channelId: "msteams", timestamp: new Date(at).toISOString(), from: from.teams, serviceUrl, recipient: { id: "bot" },
      conversation: { id: !other ? "dm-" + from.userId : other.id + (other.type === "channel" && other.root ? ";messageid=" + other.root : ""), conversationType: other?.type ?? "personal", isGroup: !!other },
      ...(other?.root && { replyToId: other.root }), channelData: { tenant: { id: tenant } },
      ...(mention ? { text: "<at>Setall</at> " + text, entities: [{ type: "mention", mentioned: { id: "bot" }, text: "<at>Setall</at>" }] } : { text }),
    }) }),
    route: async () => post(teams.routes),
  }),
};

function whatsappWebhook(value: object) {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "messages", value: {
    messaging_product: "whatsapp", metadata: { phone_number_id: PHONE, display_phone_number: "15550001111" }, ...value } }] }] });
  return new Request("https://waka.example/eve/v1/whatsapp", { method: "POST", body,
    headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + signature("secret", body, "hex") } });
}

let seq = Date.now();
/** One chat, driven through the channel's own webhook and event handlers. Eve only records what it is given. */
function conversation(name: keyof typeof APPS, room?: Room) {
  const app = APPS[name](room);
  const state = { events: [] as object[], failing: false };
  async function deliver(request: Request) {
    const sent: Options[] = [], work: Promise<unknown>[] = [];
    const failures: unknown[] = [];
    await (await app.route()).handler(request, {
      waitUntil: (task: Promise<unknown>) => { work.push(task.catch((error) => failures.push(error))); },
      resolveSession: async () => ({ async *stream() { yield* state.events; } }),
      from: () => ({ async send(_message: unknown, options: Options) {
        sent.push(options);
        if (state.failing) throw new Error("Eve is down");
        return {};
      } }),
    } as never).catch((error) => failures.push(error));
    await Promise.all(work);
    return sent;
  }
  const say = (from: Person, text: string, said: Said = {}) => deliver(app.request(from, text, { id: String(++seq), at: Date.now() + 2_000, ...said }));
  async function play(current: SessionAuthContext, type: keyof Adapter, data: object, view = emptySessionView()) {
    const { adapter, ctx } = await app.adapter();
    const session = { id: randomUUID(), auth: { current, initiator: current }, turn: { id: "turn" } };
    const context = new ContextContainer();
    context.set(SessionKey, session);
    const start = posts.length;
    await contextStorage.run(context, () => adapter[type]({ type, data, scope: { turnId: "turn" } }, { session, view, ...ctx }));
    return posts.slice(start).map(({ text }) => text).join("\n");
  }
  /** The turn of a message fails: before the model started, after it answered, or while it called a tool. */
  function failTurn([sent]: Options[], model?: "completed" | "interrupted") {
    const view = emptySessionView();
    if (model) foldLine(view, { facts: [
      { type: "turn.started", data: { turnId: "turn", follows: null, cause: { deliveryId: "d" } } },
      { type: "model.requested", data: { runId: "r", owner: { turnId: "turn" } } },
      { type: "call.requested", data: { callId: "c", owner: { turnId: "turn" }, capability: { kind: "tool", name: "send_email" }, input: {} } },
      { type: "model.settled", data: { runId: "r", outcome: model } },
    ] }, view.position, { retention: "operational" });
    return play(sent!.auth, "turn.settled", { turnId: "turn", outcome: "failed", error: { code: "server_error" } }, view);
  }
  /** A real due run of Ana's. */
  async function run(visibility: "personal" | "org" = room ? "org" : "personal", reminderId?: string) {
    const chat = await ensureChat({ organizationId: orgId, platform: name, threadRootId: ana.memberId, ...app.chat() });
    const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 60_000);
    const task = await createReminder({ organizationId: orgId, createdByUserId: ana.userId, chatId: chat.id, title: "Digest", instruction: "Update the sales report",
      visibility, contextMode: "task", timeZone: "UTC", schedule: { kind: "once", at: at.toISOString().slice(0, 16) }, now: new Date(at.getTime() - 60_000) });
    const jobs: { auth: SessionAuthContext }[] = [];
    await dispatchDueReminders(async (job) => { jobs.push(job as never); }, undefined, { reminderIds: [task.id] });
    const current = jobs[0]!.auth;
    const runId = String(current.attributes.scheduledOccurrenceId), segmentId = String(current.attributes.scheduledSegmentId);
    if (reminderId) Object.assign(current.attributes, { scheduledReminderId: reminderId });
    if (reminderId) await db.update(tables.reminderOccurrence).set({ reminderId, scheduledAt: new Date(Date.now() - randomInt(1e9)) }).where(eq(tables.reminderOccurrence.id, runId));
    return { taskId: task.id, runId, segmentId, current,
      fail: (code = "server_error") => play(current, "turn.settled", { turnId: "turn", outcome: "failed", error: { code } }),
      async report(text: string, outcome?: "partial") {
        if (outcome) await recordScheduledOutcome(segmentId, outcome);
        return play(current, "content.completed", { partId: "p", kind: "text", phase: "reply", value: text });
      } };
  }
  return { say, deliver, run, failTurn, state };
}
const app = async (name: keyof typeof APPS) => name === "telegram" ? telegram : name === "teams" ? teams
  : name === "whatsapp" ? (await import("../channels/whatsapp")).default : (await import("../channels/imessage")).default;
const background = (sent: Options[]) => {
  assert.equal(sent.length, 1);
  return sent[0]!.context?.find((text) => text.includes("their own scheduled task stopped part-way"));
};

for (const name of ["telegram", "whatsapp", "imessage", "teams"] as const) {
  test(`${name}: the creator's next message in a one-to-one chat continues the stopped run, with its full background`, async (t) => {
    const { say, run, failTurn, state } = conversation(name);
    const plain = await say(ana, "Hello");
    assert.equal(background(plain), undefined);

    assert.match(await (await run()).fail(), /Reply here to continue it\./);
    assert.equal(background(await say(ana, "Written before the notice", { at: Date.now() - 60_000 })), undefined);
    assert.equal(background(await say(bob, "continue")), undefined, "an admin in their own chat");
    // An open request comes first, also when the app delivers that message again after it was settled.
    state.events.push({ type: "interaction.opened", data: { interactionId: "i" } });
    const answer = { id: String(++seq) };
    assert.equal(background(await say(ana, "Make it shorter", answer)), undefined);
    state.events.push({ type: "interaction.settled", data: { interactionId: "i" } });
    if (name === "telegram" || name === "teams") assert.equal(background(await say(ana, "Make it shorter", answer)), undefined);
    // So does the time-limit card of another run, which stays open here.
    const waiting = await run();
    t.mock.method(turnMark, "get", () => ({ unattended: true, activeSinceMs: 0, costUsd: 0, checkpoint: { steps: 2, progress: "Counting." } }));
    const interactionId = randomUUID();
    await showScheduledBudget({ id: randomUUID(), auth: { current: waiting.current } }, interactionId, async () => {});
    assert.equal(background(await say(ana, "What is the capital of France?")), undefined);
    await closeScheduledBudget(interactionId);
    // A send that fails gives the notice back, and the message does not go out a second time.
    state.failing = true;
    assert.match(background(await say(ana, "continue"))!, /Task: "Digest"/);
    state.failing = false;
    const reply = { id: String(++seq) };
    const continued = await say(ana, "continue", reply);
    assert.match(background(continued)!, /a reply from the task's creator.*\n[\s\S]*Task instruction: "Update the sales report"\nWhy it stopped: server_error/);
    assert.doesNotMatch(background(continued)!, /Other people can read|already continued/);
    assert.deepEqual(continued[0]!.turnPolicy, plain[0]!.turnPolicy);
    assert.equal(continued[0]!.idempotencyKey, reply.id);
    // Chat SDK drops a second delivery itself.
    if (name === "telegram" || name === "teams") assert.equal(background(await say(ana, "continue", reply)), background(continued));
    assert.equal(background(await say(ana, "and add last week")), undefined, "the conversation has the background now");
    // Without credits the turn ends before the model reads the background, so the next reply brings it again.
    await failTurn(continued, "completed");
    assert.equal(background(await say(ana, "continue")), undefined);
    await failTurn(continued);
    const retried = background(await say(ana, "continue"))!;
    assert.match(retried, /Task: "Digest"/);
    assert.doesNotMatch(retried, /already continued/);
    // A tool that had started may have changed something, so the next reply is warned.
    await failTurn(continued, "interrupted");
    assert.match(background(await say(ana, "continue"))!, /already continued this run at 20/);
    // A second message that joins the turn keeps the run in its attributes.
    assert.ok((Reflect.get(await app(name), "adapter").preserveAuthAttributes as string[]).includes("continuedRun"));
  });

  test(`${name}: a later finished result settles the task's notice, and an unfinished one offers a reply`, async () => {
    const { say, run } = conversation(name);
    const stopped = await run();
    await stopped.fail();
    assert.doesNotMatch(await (await run("personal", stopped.taskId)).report("All done."), /continue it/);
    assert.equal(background(await say(ana, "continue")), undefined, "the task finished since");
    await (await run()).fail();
    await (await run()).report("Another task is done.");
    assert.match(background(await say(ana, "continue"))!, /server_error/);

    // A task that runs once a week says so under its result, which is no notice of a stopped run.
    await (await run()).fail();
    const weekly = await run();
    await db.insert(tables.chatStateCache).values({ keyPrefix: QUIET_TASK_PREFIX, cacheKey: weekly.taskId, value: new Date(Date.now() - 8 * 86_400_000).toISOString() });
    assert.match(await weekly.report("All done."), /this now runs once a week/);
    assert.match(background(await say(ana, "continue"))!, /server_error/);

    assert.match(await (await run("org")).report("The stock file is missing.", "partial"), /The stock file is missing\.[\s\S]*The person who created the automation can continue it by replying here\./);
    assert.match(background(await say(ana, "Here is the link"))!, /Why it stopped: partial/);
  });
}

const channelMembers = (t: TestContext) => t.mock.method(teamsMembership, "channelMembers", async () =>
  [ana, bob].map(({ teams }) => ({ tenantId: tenant, aadObjectId: teams.aadObjectId, roles: [] })));

for (const type of ["groupChat", "channel"] as const) {
  test(`teams ${type}: the creator continues from the room with names and outcomes only, and a colleague does not`, async (t) => {
    channelMembers(t);
    const room: Room = { id: randomUUID(), type, ...(type === "channel" ? { root: "100" } : { root: "7" }) };
    const at = { orgId, connectionId, room: room.id };
    await rememberTeamsRoom(connectionId, room.id, { channelData: { team: { id: room.id } } }, type);
    if (type === "channel") await teamsChannelHost(at, { channelData: { team: { aadGroupId: orgId } } });
    const { say, run, failTurn, state } = conversation("teams", room);
    const stopped = await run();
    assert.match(await stopped.fail(), /The person who created the automation can continue it by replying to this message and mentioning @Setall\./);
    assert.deepEqual(await say(ana, "continue", { mention: false }), [], "a notice does not make Setall read messages without a mention");
    assert.equal(background(await say(bob, "continue")), undefined);
    assert.equal(background(await say(ana, "continue", { room: null })), undefined, "her private chat");
    if (type === "channel") assert.equal(background(await say(ana, "continue", { room: { ...room, root: "200" } })), undefined, "another thread");
    state.events.push({ type: "interaction.opened", data: { interactionId: "i" } });
    assert.equal(background(await say(ana, "Make it shorter")), undefined);
    state.events.length = 0;
    await db.update(tables.reminder).set({ title: "My raise" }).where(eq(tables.reminder.id, stopped.taskId));
    await failTurn(await say(ana, "continue"));
    const text = background(await say(ana, "continue"))!;
    assert.match(text, /Other people can read this conversation[\s\S]*Task: "Digest"\nWhy it stopped: server_error/);
    assert.doesNotMatch(text, /Update the sales report/);

    // Where Waka already follows the thread, a reply without a mention continues it as well, and still may be left alone.
    await (await run()).fail();
    await recordTeamsPost(at, type === "channel" ? room.root! : "");
    const follow = await say(ana, "continue", { mention: false });
    assert.match(background(follow)!, /Task: "Digest"/);
    assert.equal(follow[0]!.turnPolicy, "queue");
    assert.match(follow[0]!.context!.join("\n"), /does not mention you/);
  });
}

test("teams: a notice that starts its own channel post is answered in that post's thread", async (t) => {
  channelMembers(t);
  const room: Room = { id: randomUUID(), type: "channel" };
  await rememberTeamsRoom(connectionId, room.id, { channelData: { team: { id: room.id } } }, "channel");
  await teamsChannelHost({ orgId, connectionId, room: room.id }, { channelData: { team: { aadGroupId: orgId } } });
  const { say, run } = conversation("teams", room);
  await (await run()).fail();
  assert.match(background(await say(ana, "continue", { room: { ...room, root: posts.at(-1)!.id } }))!, /Task: "Digest"/);
});

test("teams: a thumbs up answers Setall's question and leaves the notice to the next message", async () => {
  const { say, deliver, run } = conversation("teams");
  await (await run()).fail();
  const chat = { id: "dm-" + ana.userId, conversationType: "personal" }, question = randomUUID();
  await noteTeamsQuestion({ orgId, teamsConnectionId: connectionId, teamsConversationId: chat.id, teamsConversationType: "personal",
    teamsReplyToId: "", teamsUserId: ana.teams.id, teamsAadObjectId: ana.teams.aadObjectId }, question, "Shall I add the dates?");
  const sent = await deliver(new Request("https://waka.example/eve/v1/teams", { method: "POST", body: JSON.stringify({
    type: "messageReaction", id: "f:" + randomUUID(), channelId: "msteams", from: ana.teams, serviceUrl, recipient: { id: "bot" },
    conversation: chat, replyToId: question, reactionsAdded: [{ type: "like" }], channelData: { tenant: { id: tenant } },
  }) }));
  assert.equal(background(sent), undefined);
  assert.match(sent[0]!.context!.join("\n"), /reacted with a thumbs up/);
  assert.match(background(await say(ana, "continue"))!, /Task: "Digest"/);
});

test("whatsapp: a message that releases a held notice is no reply to it, and the next one is", async () => {
  const { say, deliver, run } = conversation("whatsapp");
  for (const stop of [
    async () => (await run()).fail(),
    async () => (await run()).report("The stock file is missing.", "partial"),
  ]) {
    windowClosed = true;
    await stop();
    assert.equal(posts.at(-1)!.template, true);
    windowClosed = false;
    const start = posts.length;
    const releasing = Date.now();
    assert.equal(background(await say(ana, "ok", { at: releasing })), undefined);
    assert.match(posts.slice(start).map(({ text }) => text).join("\n"), /Reply here to continue it\./);
    assert.equal(background(await say(ana, "sent right after it", { at: releasing })), undefined);
    assert.match(background(await say(ana, "continue"))!, /Task instruction/);
  }
  // Meta can accept a message and reject it later. Until its release the person has not seen it.
  const rejected = () => deliver(whatsappWebhook({ statuses: [{ id: "wamid." + posts.at(-1)!.id, status: "failed", errors: [{ code: 131047 }] }] }));
  for (const stop of [async () => (await run()).fail(), async () => (await run()).report("The stock file is missing.", "partial")]) {
    await stop();
    await rejected();
    assert.equal(posts.at(-1)!.template, true);
    assert.equal(background(await say(ana, "ok", { at: Date.now() })), undefined);
    assert.match(background(await say(ana, "continue"))!, /Task instruction/);
  }
  // Without a template nothing is held, so nothing is left to continue here.
  process.env.WHATSAPP_SCHEDULED_TEMPLATE = "";
  try {
    for (const stop of [async () => (await run()).fail(), async () => (await run()).report("The stock file is missing.", "partial")]) {
      await stop();
      await rejected();
      assert.equal(background(await say(ana, "continue")), undefined);
    }
  } finally {
    process.env.WHATSAPP_SCHEDULED_TEMPLATE = "scheduled_task_ready";
  }
});

test("whatsapp: a finished result that was held settles the task's notice before the message that releases it", async () => {
  const { say, run } = conversation("whatsapp");
  const stopped = await run();
  await stopped.fail();
  windowClosed = true;
  const later = await run("personal", stopped.taskId);
  await later.report("All done.");
  windowClosed = false;
  assert.equal(background(await say(ana, "continue")), undefined);
  assert.equal(requireRow(await db.query.message.findFirst({ where: { id: later.segmentId } })).status, "done");
});

/**
 * Ana is asked to approve something too long for one message, through the channel's own handlers. `meanwhile` runs while the
 * app still holds the second of the two messages that go out before the card.
 */
async function longApproval(name: keyof typeof APPS, meanwhile: () => Promise<void> = async () => {}) {
  const { say } = conversation(name);
  const [first] = await say(ana, "Write to everyone");
  const adapter = Reflect.get(await app(name), "adapter");
  const interactionId = randomUUID(), callId = randomUUID(), card = "Send an email?\nThe 2 messages above show everything: 60 recipients.";
  const session = { id: randomUUID(), auth: { current: first!.auth, initiator: first!.auth }, turn: { id: "turn" } };
  await rememberConnectorTarget("connector-action-target", orgId, ana.userId, JSON.stringify([session.id, callId]), heldForDetails("{}"));
  const request = { kind: "approval", prompt: withDetails(["1. first@example.test", "2. second@example.test"], card),
    options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] };
  const { view, run } = eveInteractions([{ interactionId, request }], { ...session, sessionId: session.id });
  // Eve starts a session with the state of its first message, and gives the state of each later one to `deliver`.
  const state = { ...structuredClone(adapter.state), ...first!.state };
  const context = (state: object) => ({ ...adapter.createAdapterContext({ state, session }), state, session, view });
  const ctx = context(state), start = posts.length;
  taking = async (body) => { if (body.includes("second@")) await meanwhile(); };
  await run(async () => {
    await adapter["interaction.opened"]({ type: "interaction.opened", data: { interactionId, subject: { callId }, request }, scope: { turnId: "turn" } }, ctx);
    await adapter.committed({ facts: [{ type: "turn.paused", data: { turnId: "turn" } }] }, ctx);
  }).finally(() => { taking = undefined; });
  return { say, state, card, request, interactionId, shown: posts.slice(start),
    /** Eve hands over a message it held until the handlers above were done. */
    take: ([sent]: Options[], message: string, held: object = state): Promise<{ answers?: object[]; message?: string } | undefined> =>
      run(() => adapter.deliver({ auth: sent!.auth, message, state: sent!.state }, held === state ? ctx : context(held))),
    settle: (outcome: string, response?: object) => run(() => adapter["interaction.settled"]({ type: "interaction.settled", data: { interactionId, outcome, response } }, ctx)) };
}

for (const name of ["telegram", "whatsapp", "imessage", "teams"] as const) {
  test(`${name}: an answer sent before the card of a long approval does not count, and one sent after it does`, async () => {
    const early: Record<string, Options[]> = {}, words = "yes, send it";
    const { say, state, shown, interactionId, take } = await longApproval(name, async () => {
      for (const text of ["approve", "1", "Deny", words]) early[text] = await conversation(name).say(ana, text);
    });
    assert.equal(shown.length, 3);
    const hint = APPROVAL_COPY.en.earlyAnswerHint, last = () => posts.at(-1)!.text;
    for (const text of ["approve", "1", "Deny"]) {
      const count = posts.length;
      assert.equal(await take(early[text]!, text), undefined, text);
      assert.deepEqual([posts.length, last()], [count + 1, hint], text);
    }
    assert.equal(await take([{ ...early.approve![0]!, state: undefined }], "approve"), undefined, "a message without a time is not trusted");
    // The app delivered this one late.
    assert.equal(await take(await say(ana, "approve", { at: Date.now() - 5_000 }), "approve"), undefined);
    assert.equal(last(), hint);
    // Teams and iMessage say when to the millisecond, so an answer from just before the card does not count either.
    if (name === "teams" || name === "imessage") {
      const at = Reflect.get(state, "wakaPendingApprovals")[interactionId].shownAt - 300;
      assert.equal(await take(await say(ana, "approve", { at: at % 1000 ? at : at - 1 }), "approve"), undefined);
      assert.equal(last(), hint);
    }
    const count = posts.length;
    for (const [sent, counts] of [[early[words]!, false], [await say(ana, words), true]] as const) {
      const held = structuredClone(state);
      assert.equal((await take(sent, words, held))?.message, words);
      assert.equal(Reflect.has(held, "wakaReply"), counts, "only words sent after the card can answer the same request when it is made again");
    }
    assert.deepEqual((await take(await say(ana, "1"), "1"))?.answers, [{ interactionId, optionId: "approve" }]);
    assert.equal(posts.length, count);
  });
}

for (const [outcome, optionId] of [["accepted", "approve"], ["declined", "deny"], ["withdrawn", undefined]] as const) {
  test(`imessage: Linq keeps the short card of a long approval when it is ${outcome}`, async () => {
    const { state, card, request, settle } = await longApproval("imessage");
    const count = posts.length;
    await settle(outcome, optionId && { optionId });
    const [edited, ...more] = posts.slice(count).map(({ text }) => text);
    assert.deepEqual(more, []);
    assert.ok(edited!.startsWith(card) && !/@example\.test|\f/.test(edited!), edited);
    assert.deepEqual(Reflect.get(state, "pendingInputCards"), {});
    assert.match(request.prompt, /second@example/, "Eve's own request still has the whole list");
  });
}
