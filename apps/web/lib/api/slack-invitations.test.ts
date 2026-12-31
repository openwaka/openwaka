import { db, SLACK_INVITATION_PREFIX, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { and, eq, like, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { after, test, type TestContext } from "node:test";

import { placeholderEmail, resolveSlackMember } from "../../agent/lib/slack-member";
import { slackWorkspace } from "../../agent/lib/slack-room-fixture";
import { pruneExpiredSlackThreadCache } from "../../agent/lib/slack-thread-cache";
import { GET, POST } from "../../app/api/orgs/[orgId]/channels/slack/people/route";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { openToolsLink } from "../connect-link";
import { slackConnectionForTeam } from "../slack-connection";
import { inviteSlackPeople, stopSlackMessages } from "./slack-invitations";
import { disconnectSlack } from "./slack-oauth";

after(async () => {
  setSessionResolverForTests(undefined);
  await db.$client.end();
});

type Workspace = Awaited<ReturnType<typeof setup>>;

/** Daniel, an admin who connected Slack, and a workspace directory of the test's own. Nothing leaves this process. */
async function setup(t: TestContext) {
  const mia = randomUUID() + "@example.test";
  const workspace = await slackWorkspace(t, { UMIA: mia });
  const { orgId, userId } = workspace;
  await db.update(tables.user).set({ name: "Daniel" }).where(eq(tables.user.id, userId));
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, userId));
  const [{ slackTeamId }] = await db.update(tables.slackConnection).set({ createdById: userId }).where(eq(tables.slackConnection.organizationId, orgId)).returning();
  const person = (id: string, real_name: string, profile: object = {}, account: object = {}) =>
    ({ id, name: real_name.toLowerCase(), team_id: slackTeamId, is_restricted: false, profile: { real_name, ...profile }, ...account });
  const directory: object[] = [
    person("USENDER", "Daniel S", { email: userId + "@example.test" }),
    person("UMIA", "Mia Chen", { first_name: "Mia", email: mia, image_72: "https://a.test/72.png", image_192: "https://a.test/192.png" }),
  ];
  const posts: { to: string; text: string; button?: { text: { text: string }; url: string } }[] = [];
  const lists: URLSearchParams[] = [];
  const slack: { list?: () => Response; post?: (to: string, attempt: number) => Response | Promise<Response>; channels?: (operation: string, channel: string) => object } = {};
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const operation = String(input instanceof Request ? input.url : input).split("/").at(-1);
    const fields = new URLSearchParams(String(init?.body));
    if (operation === "users.list") {
      lists.push(fields);
      return slack.list?.() ?? Response.json({ ok: true, members: directory });
    }
    if (slack.channels && operation?.startsWith("conversations.")) return Response.json(slack.channels(operation, fields.get("channel") ?? ""));
    if (operation !== "chat.postMessage") return fetch(input, init);
    const to = fields.get("channel")!;
    // Slack takes a message with a button as blocks, and the same text for the notification.
    const [message, actions] = JSON.parse(fields.get("blocks") ?? "[]");
    if (message) assert.equal(fields.get("text"), message.text);
    const attempt = posts.push(message ? { to, text: message.text, button: actions.elements[0] } : { to, text: fields.get("markdown_text")! });
    // Give the other request time to overlap.
    await sleep(5);
    return await slack.post?.(to, attempt) ?? Response.json({ ok: true, channel: "D" + to, ts: attempt + ".1" });
  });
  return { ...workspace, slackTeamId, person, directory, posts, lists, slack };
}

async function call(w: Workspace, ids?: unknown, { userId = w.userId as string, orgId = w.orgId, query = "" } = {}) {
  setSessionResolverForTests(async () => userId);
  const params = { params: Promise.resolve({ orgId }) };
  const url = "http://localhost/api" + query;
  const response = await (ids === undefined ? GET(new Request(url), params) : POST(new Request(url, { method: "POST", body: JSON.stringify({ ids }) }), params));
  return { status: response.status, ...await response.json() };
}

const states = async (w: Workspace) => Object.fromEntries((await call(w)).people.map((person: { id: string; state: string }) => [person.id, person.state]));

/** Moves what Waka remembers about someone's invitation back in time. */
const age = (w: Workspace, id: string, change: { updatedAt?: ReturnType<typeof sql>; expiresAt?: ReturnType<typeof sql> }) => db.update(tables.chatStateCache).set(change)
  .where(and(eq(tables.chatStateCache.keyPrefix, SLACK_INVITATION_PREFIX), like(tables.chatStateCache.cacheKey, `${w.orgId}:%:${id}`)));

/** Colleagues with IDs UNEW0, UNEW1 and so on. */
function addColleagues(w: Workspace, count: number) {
  const ids = Array.from({ length: count }, (_, index) => "UNEW" + index);
  w.directory.push(...ids.map(id => w.person(id, id)));
  return ids;
}

test("an admin sees the full members of the workspace and what Setall would write", async t => {
  const w = await setup(t);
  const { orgId, slackTeamId, person, directory, slack, lists } = w;
  const users = { ada: randomUUID(), bo: randomUUID(), member: await makeTestUser(), outsider: await makeTestUser() };
  const otherOrg = await makeTestOrg();
  t.after(async () => { await dropTestOrgs([otherOrg]); await dropTestUsers(Object.values(users)); });
  await db.insert(tables.user).values([
    { id: users.ada, name: "Ada", email: users.ada + "@example.test", emailVerified: true },
    { id: users.bo, name: "Bo", email: placeholderEmail(slackTeamId, "UBO"), emailVerified: false },
  ]);
  for (const id of [users.ada, users.bo, users.member]) await makeTestMember(orgId, id);
  await makeTestMember(otherOrg, users.outsider);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.organizationId, otherOrg));
  await db.insert(tables.slackAutoJoinBlock).values([
    { organizationId: orgId, email: "left@example.test" }, { organizationId: orgId, email: placeholderEmail(slackTeamId, "UREMOVED") },
  ]);
  directory.push(
    // Ada joined with her email address, Bo by writing to Waka in Slack.
    person("UADA", "Ada", { email: users.ada.toUpperCase() + "@Example.test" }), person("UBO", "Bo", { email: "bo@example.test" }),
    person("ULEFT", "Left", { email: "Left@example.test" }), person("UREMOVED", "Removed", { email: "new@example.test" }),
    ...[{ is_restricted: true }, { is_ultra_restricted: true }, { is_bot: true }, { is_app_user: true }, { deleted: true }, { is_external: true },
      { is_stranger: true }, { team_id: "TOTHER" }].map((account, index) => person("UOMIT" + index, "Omit", {}, account)),
    person("UZOE", "Zoe"),
  );
  assert.deepEqual(await call(w), {
    status: 200,
    people: [
      { id: "UADA", name: "Ada", image: null, state: "joined" },
      { id: "UBO", name: "Bo", image: null, state: "joined" },
      { id: "UMIA", name: "Mia Chen", image: "https://a.test/192.png", state: "new" },
      { id: "UZOE", name: "Zoe", image: null, state: "new" },
    ],
    message: "Hi Mia, I'm Setall, your team's AI assistant. Daniel added me to your Slack. Ask me a question or give me something to do, right here in this chat.",
  });

  const reads = lists.length;
  for (const ids of [undefined, ["UMIA"]]) {
    assert.deepEqual(await call(w, ids, { userId: users.member }), { status: 403, error: "forbidden_role" });
    assert.deepEqual(await call(w, ids, { userId: users.outsider }), { status: 404, error: "not_found" });
    assert.deepEqual(await call(w, ids, { userId: users.outsider, orgId: otherOrg }), { status: 404, error: "slack_not_connected" });
  }
  for (const ids of [[], ["UMIA; DROP"], ["CPUBLIC"], "UMIA", Array.from({ length: 101 }, (_, index) => "UNEW" + index)]) {
    assert.deepEqual(await call(w, ids), { status: 400, error: "invalid_people" });
  }
  assert.equal(lists.length, reads, "a refused request reads nothing from Slack");
  for (const [error, status, code] of [["missing_scope", 409, "slack_missing_scope"], ["ratelimited", 502, "slack_unavailable"]] as const) {
    slack.list = () => Response.json({ ok: false, error });
    for (const ids of [undefined, ["UMIA"]]) assert.deepEqual(await call(w, ids), { status, error: code });
  }
  delete slack.list;

  // Whoever has no place on the list gets no message either, whatever the request says.
  const { sent, failed } = await call(w, ["UMIA", "UADA", "UBO", "USENDER", "ULEFT", "UREMOVED", "UOMIT0", "UOMIT2", "UOMIT4", "UELSEWHERE"]);
  assert.deepEqual([sent, failed.sort()], [["UMIA"], ["UELSEWHERE", "ULEFT", "UOMIT0", "UOMIT2", "UOMIT4", "UREMOVED"]]);
  assert.deepEqual(w.posts.map(post => post.to), ["UMIA"]);
});

test("everyone is written to once, in their own language", async t => {
  const w = await setup(t);
  const { person, directory, posts, userId } = w;
  const [lena, noor] = [randomUUID(), randomUUID()];
  t.after(() => dropTestUsers([lena, noor]));
  await db.insert(tables.user).values({ id: lena, name: "Lena", email: lena + "@example.test", emailVerified: true, locale: "de" });
  await db.update(tables.user).set({ locale: "zh" }).where(eq(tables.user.id, userId));
  directory.push(
    // Lena uses Waka in another team, in German. Rui's Slack is in Portuguese. Waka does not speak Noor's language.
    person("ULENA", "Lena", { email: lena + "@example.test" }, { locale: "en-GB" }), person("URUI", "Rui", {}, { locale: "pt-BR" }),
    person("UNOOR", "Noor", {}, { locale: "nl-NL" }), person("UKIM", "[Kim](https:*//evil.test) _<!channel>_ @U0123456789", {}, { locale: "en-US" }),
  );
  const events = captureProductEvents(t);
  const ids = ["ULENA", "URUI", "UNOOR", "UKIM", "UGUEST", "ULENA"];
  const { status, sent, failed } = await call(w, ids);
  assert.deepEqual([status, sent.sort(), failed], [200, ["UKIM", "ULENA", "UNOOR", "URUI"], ["UGUEST"]]);
  assert.deepEqual(Object.fromEntries(posts.map(post => [post.to, post.text])), {
    ULENA: "_Von Daniel über Setall_\n\nHallo Lena, ich bin Setall, der KI-Assistent Ihres Teams. Daniel hat mich zu Ihrem Slack hinzugefügt. Stellen Sie mir eine Frage oder geben Sie mir eine Aufgabe, direkt hier in diesem Chat.",
    URUI: "_De Daniel via Setall_\n\nOlá, Rui. Sou a Setall, a assistente de IA da sua equipe. Daniel me adicionou ao Slack de vocês. Faça uma pergunta ou me passe uma tarefa aqui mesmo, nesta conversa.",
    UNOOR: "_由 Daniel 通过 Setall 发送_\n\nNoor 你好，我是 Setall，你们团队的 AI 助手。Daniel 把我加进了你们的 Slack。想问什么，或者有什么事要我做，直接在这里发给我就行。",
    UKIM: "_From Daniel via Setall_\n\nHi Kim(https evil.test) !channel U0123456789, I'm Setall, your team's AI assistant. Daniel added me to your Slack. Ask me a question or give me something to do, right here in this chat.",
  });
  const event = await events.next();
  assert.equal(event.event, "waka_slack_teammates_invited");
  assert.equal(event.distinct_id, userId);
  const { sent_count, failed_count, reminded_count } = ownProperties(event);
  assert.deepEqual([sent_count, failed_count, reminded_count], [4, 1, 0]);
  assert.doesNotMatch(JSON.stringify(event), /Lena|ULENA|UGUEST|Rui/);

  assert.deepEqual(await states(w), { UKIM: "invited", ULENA: "invited", UMIA: "new", UNOOR: "invited", URUI: "invited" });
  assert.deepEqual(await call(w, ids.slice(0, 4)), { status: 200, sent: [], failed: [] });
  assert.equal(posts.length, 4);
  await events.none();

  // Another admin did not add Waka, so the message does not say so. A week later the same person can be asked again.
  await db.update(tables.slackConnection).set({ createdById: null }).where(eq(tables.slackConnection.organizationId, w.orgId));
  await age(w, "UKIM", { expiresAt: sql`now()` });
  assert.deepEqual(await call(w, ["UKIM", "ULENA"]), { status: 200, sent: ["UKIM"], failed: [] });
  assert.match(posts.at(-1)!.text, /Daniel asked me to write to you\./);
  // Nothing about someone who is never asked again stays behind.
  await age(w, "ULENA", { expiresAt: sql`now()` });
  await pruneExpiredSlackThreadCache();
  const kept = await db.select({ key: tables.chatStateCache.cacheKey }).from(tables.chatStateCache)
    .where(and(eq(tables.chatStateCache.keyPrefix, SLACK_INVITATION_PREFIX), like(tables.chatStateCache.cacheKey, w.orgId + ":%")));
  assert.deepEqual(kept.map(({ key }) => key.split(":").at(-1)).sort(), ["UKIM", "UNOOR", "URUI"]);
});

test("whoever has not come a day after the invitation gets one reminder, however often an admin asks", async t => {
  const w = await setup(t);
  const { posts, slack } = w;
  const mia = async () => (await call(w)).people.find((person: { id: string }) => person.id === "UMIA");
  const nobody = { status: 200, sent: [], failed: [] };
  await call(w, ["UMIA"]);
  await age(w, "UMIA", { updatedAt: sql`now() - interval '23 hours'` });
  assert.equal((await mia()).remindable, undefined);
  assert.deepEqual(await call(w, ["UMIA"]), nobody);

  await age(w, "UMIA", { updatedAt: sql`now() - interval '24 hours'` });
  assert.deepEqual([(await mia()).state, (await mia()).remindable], ["invited", true]);
  // Slack refuses the first try, so the next one still may.
  slack.post = () => Response.json({ ok: false, error: "messages_tab_disabled" });
  assert.deepEqual(await call(w, ["UMIA"]), { status: 200, sent: [], failed: ["UMIA"] });
  assert.equal((await mia()).remindable, true);
  delete slack.post;
  posts.length = 0;
  const events = captureProductEvents(t);
  const [one, two] = await Promise.all([call(w, ["UMIA"]), call(w, ["UMIA"])]);
  assert.deepEqual([...one.sent, ...two.sent, ...one.failed, ...two.failed], ["UMIA"]);
  assert.deepEqual(posts, [{ to: "UMIA", text: "_From Daniel via Setall_\n\nHi Mia, I'm still here if you want a hand. Ask me a question or give me something to do, right here in this chat." }]);
  const { sent_count, reminded_count } = ownProperties(await events.next());
  assert.deepEqual([sent_count, reminded_count], [1, 1]);

  await age(w, "UMIA", { updatedAt: sql`now() - interval '3 days'` });
  assert.deepEqual([(await mia()).state, (await mia()).remindable], ["invited", undefined]);
  assert.deepEqual(await call(w, ["UMIA"]), nobody);
  // A week after the reminder she is new, and an invitation can be followed by a reminder again.
  await age(w, "UMIA", { expiresAt: sql`now()` });
  assert.deepEqual((await call(w, ["UMIA"])).sent, ["UMIA"]);
  assert.match(posts.at(-1)!.text, /added me to your Slack/);
  await age(w, "UMIA", { updatedAt: sql`now() - interval '1 day'` });
  assert.equal((await mia()).remindable, true);
  // Without a clear answer the reminder may have arrived, so it is not sent again.
  slack.post = () => { throw new TypeError("connection reset"); };
  assert.deepEqual((await call(w, ["UMIA"])).failed, ["UMIA"]);
  assert.equal((await mia()).remindable, undefined);
});

test("whoever asked Setall to stop gets no invitation and no reminder until they take it back", async t => {
  const w = await setup(t);
  const { posts, slack } = w;
  const [never, late] = addColleagues(w, 2);
  const stop = (id: string, stopped = true) => stopSlackMessages({ organizationId: w.orgId, slackTeamId: w.slackTeamId }, id, stopped);
  await call(w, ["UMIA"]);
  for (const id of ["UMIA", never!]) await stop(id);
  await age(w, "UMIA", { updatedAt: sql`now() - interval '30 days'` });
  posts.length = 0;
  assert.deepEqual(await states(w), { UMIA: "invited", [never!]: "invited", [late!]: "new" });
  assert.deepEqual(await call(w, ["UMIA", never]), { status: 200, sent: [], failed: [] });
  assert.equal(posts.length, 0);

  await stop("UMIA", false);
  assert.deepEqual(await call(w, ["UMIA"]), { status: 200, sent: [], failed: [] }, "as if she had just been invited");
  await age(w, "UMIA", { updatedAt: sql`now() - interval '1 day'` });
  assert.deepEqual((await call(w, ["UMIA"])).sent, ["UMIA"]);

  // They ask while the message is on its way, and Slack then refuses it.
  slack.post = async id => { await stop(id); return Response.json({ ok: false, error: "messages_tab_disabled" }); };
  assert.deepEqual((await call(w, [late])).failed, [late]);
  assert.equal((await states(w))[late!], "invited");
});

test("a team with the tools page gets other words above a button to it, in each reader's language", async t => {
  const w = await setup(t);
  const { orgId, person, directory, posts } = w;
  process.env.WAKA_FLAG_PHONE_ONBOARDING = "another-team";
  assert.match((await call(w)).message, /Ask me a question or give me something to do/);
  process.env.WAKA_FLAG_PHONE_ONBOARDING = orgId;
  directory.push(person("ULENA", "Lena", {}, { locale: "de-DE" }), person("URUI", "Rui", {}, { locale: "pt-BR" }), person("UNOOR", "Noor", {}, { locale: "zh-CN" }));
  const ids = ["UMIA", "ULENA", "URUI", "UNOOR"];
  const texts = {
    UMIA: "_From Daniel via Setall_\n\nHi Mia, I'm Setall, your team's AI assistant. Daniel added me to your Slack. Connect a tool you use, and I can look things up there for you. Or just tell me what you need, right here in this chat.",
    ULENA: "_Von Daniel über Setall_\n\nHallo Lena, ich bin Setall, der KI-Assistent Ihres Teams. Daniel hat mich zu Ihrem Slack hinzugefügt. Verbinden Sie ein Tool, das Sie nutzen, dann schlage ich dort für Sie nach. Oder sagen Sie mir direkt hier in diesem Chat, was Sie brauchen.",
    URUI: "_De Daniel via Setall_\n\nOlá, Rui. Sou a Setall, a assistente de IA da sua equipe. Daniel me adicionou ao Slack de vocês. Conecte uma ferramenta que você usa e eu consulto as informações dela para você. Ou me diga do que precisa aqui mesmo, nesta conversa.",
    UNOOR: "_由 Daniel 通过 Setall 发送_\n\nNoor 你好，我是 Setall，你们团队的 AI 助手。Daniel 把我加进了你们的 Slack。把你常用的工具连上，我就能帮你查里面的内容。有事要我做，也可以直接在这里告诉我。",
  };
  const { people, message } = await call(w);
  assert.equal(message, texts[people[0].id as keyof typeof texts].split("\n\n")[1], "an admin sees the words that are sent");
  assert.deepEqual((await call(w, ids)).failed, []);
  const byReader = (read: (post: typeof posts[number]) => unknown) => Object.fromEntries(posts.map(post => [post.to, read(post)]));
  assert.deepEqual(byReader(post => post.text), texts);
  const labels = { UMIA: "Get started", ULENA: "Loslegen", URUI: "Começar", UNOOR: "开始" };
  assert.deepEqual(byReader(post => post.button?.text.text), labels);
  for (const { to, button } of posts) {
    const link = openToolsLink(new URL(button!.url).pathname.replace("/connect/", ""));
    assert.deepEqual([link?.orgId, link?.slackTeamId, link?.slackUserId], [orgId, w.slackTeamId, to], "the button opens the page of its own reader");
  }

  posts.length = 0;
  for (const id of ids) await age(w, id, { updatedAt: sql`now() - interval '1 day'` });
  assert.deepEqual((await call(w, ids)).failed, []);
  assert.deepEqual(byReader(post => post.text), {
    UMIA: "_From Daniel via Setall_\n\nHi Mia, I'm still here if you want a hand. Connect a tool you use, or just tell me what you need, right here in this chat.",
    ULENA: "_Von Daniel über Setall_\n\nHallo Lena, ich bin weiterhin für Sie da. Verbinden Sie ein Tool, das Sie nutzen, oder sagen Sie mir direkt hier in diesem Chat, was Sie brauchen.",
    URUI: "_De Daniel via Setall_\n\nOlá, Rui. Continuo por aqui se você precisar de ajuda. Conecte uma ferramenta que você usa ou me diga do que precisa aqui mesmo, nesta conversa.",
    UNOOR: "_由 Daniel 通过 Setall 发送_\n\nNoor 你好，需要帮忙的话，随时来找我。可以先把你常用的工具连上，也可以直接在这里告诉我要做什么。",
  });
  assert.deepEqual(byReader(post => post.button?.text.text), labels);
});

test("an admin can choose people by a small channel, which names only those on the list", async t => {
  const w = await setup(t);
  const ids = addColleagues(w, 3);
  const channel = (id: string, name: string, num_members: number, more = {}) => ({ id, name, num_members, is_channel: true, is_private: false, is_shared: false, is_ext_shared: false, is_member: false, ...more });
  const channels = [
    channel("CTEAMA", "marketing", 5), channel("CTEAMB", "sales", 9), channel("CTEAMC", "waka", 3, { is_member: true }), channel("CPAIR", "pair", 2), channel("CALL", "general", 51),
    channel("CSHARED", "partners", 6, { is_ext_shared: true, is_shared: true }), channel("CLOST", "lost", 8),
  ];
  w.slack.channels = (operation, id) => operation === "conversations.list" ? { ok: true, channels }
    : id === "CLOST" ? { ok: false, error: "ratelimited" } : { ok: true, members: ["USENDER", "UBOT", "UGUEST", ...id === "CTEAMB" ? ids : ["UMIA"]] };
  assert.deepEqual((await call(w, undefined, { query: "?groups" })).groups, [
    { id: "CTEAMC", name: "waka", people: ["UMIA"] }, { id: "CTEAMB", name: "sales", people: ids }, { id: "CTEAMA", name: "marketing", people: ["UMIA"] },
  ]);
  // Without channels the list still comes.
  w.slack.channels = () => ({ ok: false, error: "missing_scope" });
  const { status, people, groups } = await call(w, undefined, { query: "?groups" });
  assert.deepEqual([status, people.length, groups], [200, 4, []]);
  assert.equal("groups" in await call(w), false);
});

test("two requests at once never write to anyone twice", async t => {
  const w = await setup(t);
  const ids = addColleagues(w, 12);
  const [one, two] = await Promise.all([call(w, ids), call(w, ids)]);
  assert.deepEqual(w.posts.map(post => post.to).sort(), [...ids].sort());
  assert.deepEqual([...one.sent, ...two.sent].sort(), [...ids].sort());
  assert.deepEqual([one.failed, two.failed], [[], []]);
});

test("disconnecting Slack removes only that workspace's invitation rows", async t => {
  const w = await setup(t);
  await call(w, ["UMIA"]);
  const other = `${w.orgId}:TOTHER:UMIA`;
  await db.insert(tables.chatStateCache).values({ keyPrefix: SLACK_INVITATION_PREFIX, cacheKey: other, value: "1" });
  await disconnectSlack({ organizationId: w.orgId, userId: w.userId, role: "admin" });
  const rows = await db.select({ key: tables.chatStateCache.cacheKey }).from(tables.chatStateCache)
    .where(and(eq(tables.chatStateCache.keyPrefix, SLACK_INVITATION_PREFIX), like(tables.chatStateCache.cacheKey, w.orgId + ":%")));
  assert.deepEqual(rows, [{ key: other }]);
  assert.deepEqual(await call(w), { status: 404, error: "slack_not_connected" });
  await db.delete(tables.chatStateCache).where(and(eq(tables.chatStateCache.keyPrefix, SLACK_INVITATION_PREFIX), eq(tables.chatStateCache.cacheKey, other)));
});

test("a lasting rate limit stops the request, which keeps what was sent and lets the rest be invited later", async t => {
  const w = await setup(t);
  const ids = addColleagues(w, 9);
  const limit = () => Response.json({ ok: false, error: "ratelimited" }, { status: 429, headers: { "retry-after": "0" } });
  // The first message waits out one limit. From the fifth request on Slack accepts nothing.
  w.slack.post = (to, attempt) => attempt === 1 || attempt > 4 ? limit() : Response.json({ ok: true, channel: "D" + to, ts: attempt + ".1" });
  const first = await call(w, ids);
  assert.equal(first.status, 200);
  assert.equal(first.sent.length, 3);
  assert.deepEqual([...first.sent, ...first.failed].sort(), ids);
  const tried = new Set(w.posts.map(post => post.to));
  assert.ok(tried.size < ids.length, "nobody new is tried once Slack limits a message twice");
  const after = await states(w);
  for (const id of ids) assert.equal(after[id], first.sent.includes(id) ? "invited" : "new");

  delete w.slack.post;
  w.posts.length = 0;
  const second = await call(w, ids);
  assert.deepEqual([second.sent.sort(), second.failed], [[...first.failed].sort(), []]);
  assert.deepEqual(w.posts.map(post => post.to).sort(), [...first.failed].sort());
});

test("a message without a clear answer is not repeated, a refused one can be", async t => {
  const w = await setup(t);
  const [lost, broken, refused] = addColleagues(w, 3);
  w.slack.post = to => {
    if (to === lost) throw new TypeError("connection reset");
    return Response.json({ ok: false, error: to === broken ? "internal_error" : "messages_tab_disabled" });
  };
  const { sent, failed } = await call(w, [lost, broken, refused]);
  assert.deepEqual([sent, failed.sort()], [[], [lost, broken, refused]]);
  assert.deepEqual(await states(w), { UMIA: "new", [lost]: "invited", [broken]: "invited", [refused]: "new" });
  delete w.slack.post;
  w.posts.length = 0;
  assert.deepEqual(await call(w, [lost, broken, refused]), { status: 200, sent: [refused], failed: [] });
  assert.deepEqual(w.posts.map(post => post.to), [refused]);
});

test("without time left nobody is written to or remembered", async t => {
  const w = await setup(t);
  const connection = await slackConnectionForTeam(w.slackTeamId, true);
  assert.deepEqual(await inviteSlackPeople({ userId: w.userId, connection: connection! }, ["UMIA"], 0), { sent: [], failed: ["UMIA"] });
  assert.equal(w.posts.length, 0);
  assert.equal((await states(w)).UMIA, "new");
});

test("an invited person who answers joins the team as before", async t => {
  const w = await setup(t);
  assert.deepEqual((await call(w, ["UMIA"])).sent, ["UMIA"]);
  assert.equal((await states(w)).UMIA, "invited");
  const member = await resolveSlackMember("UMIA", w.slackTeamId);
  assert.equal(member?.orgId, w.orgId);
  t.after(() => dropTestUsers([member!.userId]));
  assert.equal((await states(w)).UMIA, "joined");
  assert.deepEqual(await call(w, ["UMIA"]), { status: 200, sent: [], failed: [] });
});
