import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import type { TeamsMessageActivity } from "eve/channels/teams";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import type { OrgActor } from "../../lib/api/org-context";
import { routinesView } from "../../lib/api/proactive-routines";
import { planRoutines, recordHumanActivity, routineTeam } from "../../lib/proactive-updates";
import { readTeamsSettings } from "../../lib/teams-config";
import proactive from "../instructions/proactive";
import { modelEnv, scriptedModel } from "./proactive-fixture";
import { runDueRoutine, runRoutineTurn } from "./proactive-runner";
import { webNetwork } from "./proactive-web";
import { installedTeamsHandle } from "./teams-directory";
import { followsTeamsThread, markTeamsPlaceChecked, markTeamsShared, nextTeamsPlaces, noteTeamsActivity, readTeamsProactivePost, rememberTeamsProactivePost, setTeamsFollow } from "./teams-history";
import { admitTeamsMessage } from "./teams-member";
import { serviceUrl, teamsWorkspace } from "./teams-room-fixture";
import { teamsRoutineChat, teamsRoutineLink } from "./teams-routine";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { openMemos } = requireEve("#definitions/memos.js");

after(() => db.$client.end());

const LAUNCH = "19:launch@thread.tacv2", PLANS = "19:plans@thread.tacv2", HR = "19:hr@thread.tacv2";
const quiet = [{ tool: "no_action", input: { reason: "Nothing is stuck.", category: "nothing_new" } }];
type Post = { id: string; text: string; user?: string; app?: string; replies?: Post[] };

/** Two Teams teams. Alice, an admin, and Alex are in both unless `state` says otherwise. */
async function twoTeams(t: TestContext) {
  const w = await teamsWorkspace(t), { orgId, userId, sender, peer, tenant } = w;
  Object.assign(process.env, modelEnv, { CHANNEL_SECRET_KEY: "teams-routine-tests-only" });
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.organizationId, orgId));
  await db.update(tables.user).set({ emailVerified: true, timeZone: "Asia/Shanghai" }).where(eq(tables.user.id, userId));
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, orgId));
  const [link] = await db.update(tables.teamsConnection).set({ createdById: userId, createdAt: new Date(Date.now() - 10 * 86_400_000) })
    .where(eq(tables.teamsConnection.organizationId, orgId)).returning();
  await db.insert(tables.teamsRoom).values([LAUNCH, HR].map(team => ({ connectionId: link!.id, conversationId: team, teamId: team })));
  const groups: Record<string, string> = { [LAUNCH]: randomUUID(), [HR]: randomUUID() };
  const channels: Record<string, { id: string; name?: string; type?: string }[]> = {
    [LAUNCH]: [{ id: LAUNCH }, { id: PLANS, name: "Plans", type: "standard" }, { id: "19:secret@thread.tacv2", name: "Secret", type: "private" }, { id: "19:partners@thread.tacv2", name: "Partners", type: "shared" }],
    [HR]: [{ id: HR }],
  };
  const messages: Record<string, Post[]> = {};
  const graph = ({ id, text, user = peer.aadObjectId, app, replies }: Post): object => ({
    id, messageType: "message", createdDateTime: new Date(Number(id)).toISOString(), body: { contentType: "html", content: `<p>${text}</p>` },
    from: app ? { application: { id: app, displayName: "Setall" } } : { user: { id: user, displayName: user === sender.aadObjectId ? "Alice" : "Alex" } },
    ...(replies && { replies: replies.map(graph) }),
  });
  const model = scriptedModel(), reads: string[] = [];
  const page = { status: 200, more: false }, unreachable = new Map<string, number>();
  const next = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input), path = decodeURIComponent(url.pathname);
    if (url.hostname === "ai-gateway.vercel.sh") return model.reply(input, init);
    const listed = /\/v3\/teams\/([^/]+)(\/conversations)?$/.exec(path);
    if (listed && unreachable.has(listed[1]!)) return new Response(null, { status: unreachable.get(listed[1]!)! });
    if (listed) return Response.json(listed[2] ? { conversations: channels[listed[1]!] } : { name: listed[1] === HR ? "People" : "Launch", aadGroupId: groups[listed[1]!] });
    const read = /^\/v1\.0\/teams\/([^/]+)\/channels\/([^/]+)\/messages(?:\/(\d+)(\/replies)?)?$/.exec(path);
    if (url.hostname !== "graph.microsoft.com" || !read) return next(input, init);
    const [, group, channel, root, replies] = read;
    reads.push(channel!);
    const posts = Object.entries(channels).some(([team, list]) => groups[team] === group && list.some(item => item.id === channel)) ? messages[channel!] ?? [] : undefined;
    if (!posts || page.status !== 200) return new Response(null, { status: posts ? page.status : 404 });
    const post = posts.find(item => item.id === root);
    if (root && !post) return new Response(null, { status: 404 });
    if (root && !replies) return Response.json(graph({ ...post!, replies: undefined }));
    return Response.json({ value: (root ? post!.replies ?? [] : posts).map(graph), ...(page.more && { "@odata.nextLink": "https://graph.microsoft.com/next" }) });
  });
  const room = (channel: string) => ({ orgId, connectionId: link!.id, room: channel });
  return {
    ...w, ...model, connectionId: link!.id, link: link!, messages, reads, page, unreachable, room, tenant,
    installed: { orgId, connectionId: link!.id },
    async run(place: string, ...steps: typeof model.steps) {
      model.steps.push(...steps, quiet);
      const team = (await routineTeam(orgId))!;
      return runRoutineTurn("heartbeat", team, (await teamsRoutineChat(team, (await teamsRoutineLink(team))!, place))!);
    },
    seen: () => model.prompts.at(-1)!.prompt,
  };
}

const minutesAgo = (minutes: number) => String(Date.now() - minutes * 60_000);

test("a check-in in Teams reads one team's open channels and answers in the thread", async t => {
  const w = await twoTeams(t), ask = minutesAgo(90), busy = minutesAgo(300);
  w.messages[PLANS] = [
    { id: ask, text: "Which name do we take, <b>OpenVera</b>?", replies: [{ id: minutesAgo(80), text: "No idea.", user: w.sender.aadObjectId }] },
    { id: busy, text: "Old thread" },
  ];
  w.messages[HR] = [{ id: ask, text: "SECRET-SALARY" }];
  const read = (channel: string, threadTs?: string) => ({ tool: "read_channel", input: { channel, threadTs } });
  const post = (threadTs?: string, channel = "Plans") => ({ tool: "post_to_channel", input: { channel, text: "openvera.com is taken since 2002. @everyone", threadTs } });
  const run = await w.run(LAUNCH,
    [{ tool: "list_channels", input: {} }, read("Plans"), read(HR), read("Secret"), read("19:partners@thread.tacv2"), post(ask)],
    [read(PLANS, ask)], [post(ask, HR), post(minutesAgo(1)), post(ask)], [post(ask)]);
  assert.deepEqual([run.outcome, run.delivered], ["delivered", [{ to: "channel" }]]);
  assert.deepEqual([...new Set(w.reads)], [PLANS], "no request for a channel outside this run");
  const seen = w.seen();
  for (const expected of ["Launch", "General", "OpenVera", "No idea.", w.peer.aadObjectId]) assert.ok(seen.includes(expected), expected);
  assert.ok(!seen.includes("SECRET-SALARY") && !seen.includes("Partners"));
  assert.equal(w.state.posts.length, 1);
  assert.ok(w.state.posts[0]!.path.endsWith(`/${PLANS};messageid=${ask}/activities/${ask}`), w.state.posts[0]!.path);
  assert.doesNotMatch(w.state.posts[0]!.text, /@everyone/);
  assert.equal((await readTeamsProactivePost(w.room(PLANS), ask))?.kind, "heartbeat");
  assert.ok(await followsTeamsThread(w.room(PLANS), ask), "people can answer without a mention");
  assert.equal((await w.run(LAUNCH, [post()])).outcome, "silent", "one message per channel and day");
  assert.equal((await w.run(LAUNCH, [post(undefined, "General")])).outcome, "delivered");
  assert.ok(w.state.posts[1]!.path.endsWith(`/${LAUNCH}/activities`), "a new post, not a reply");
});

test("a Teams thread that is long, gone or not readable gets no reply", async t => {
  const w = await twoTeams(t), ask = minutesAgo(90);
  w.messages[PLANS] = [{ id: ask, text: "Which name?" }];
  const steps = [[{ tool: "read_channel", input: { channel: "Plans", threadTs: ask } }], [{ tool: "post_to_channel", input: { channel: "Plans", threadTs: ask, text: "Found it." } }]];
  w.page.more = true;
  assert.equal((await w.run(LAUNCH, ...steps)).outcome, "silent");
  Object.assign(w.page, { more: false, status: 403 });
  assert.equal((await w.run(LAUNCH, ...steps)).outcome, "silent");
  assert.match(w.seen(), /no access to the messages/);
  w.page.status = 200;
  w.messages[PLANS] = [];
  assert.equal((await w.run(LAUNCH, ...steps)).outcome, "silent");
  assert.equal(w.state.posts.length, 0);
});

test("a run stays out of Teams channels with outsiders and of those where Setall may only answer mentions", async t => {
  const w = await twoTeams(t), ask = minutesAgo(5);
  w.messages[PLANS] = [{ id: ask, text: "Which name?" }];
  const read = [{ tool: "read_channel", input: { channel: "Plans", threadTs: ask } }], post = [{ tool: "post_to_channel", input: { channel: "Plans", threadTs: ask, text: "Found it." } }];
  w.state.mode = "guest";
  assert.equal((await w.run(LAUNCH, read, post)).outcome, "silent");
  w.state.mode = "ok";
  await setTeamsFollow(w.room(PLANS), w.userId, false, new Date());
  assert.equal((await w.run(LAUNCH, [{ tool: "list_channels", input: {} }], read, post)).outcome, "silent");
  assert.ok(!w.seen().includes(PLANS));
  await markTeamsShared(w.room(LAUNCH));
  assert.equal((await w.run(LAUNCH, [{ tool: "post_to_channel", input: { channel: "General", text: "Hello" } }])).outcome, "silent");
  assert.deepEqual([w.reads, w.state.posts], [[], []]);
});

test("someone from outside who joins the channel during the run stops the post", async t => {
  const w = await twoTeams(t), ask = minutesAgo(5);
  w.messages[PLANS] = [{ id: ask, text: "Which name?" }];
  w.steps.push([{ tool: "read_channel", input: { channel: "Plans", threadTs: ask } }], [{ tool: "post_to_channel", input: { channel: "Plans", threadTs: ask, text: "Found it." } }], quiet);
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (w.reads.length) w.state.mode = "guest";
    return fetch(input, init);
  });
  const team = (await routineTeam(w.orgId))!;
  assert.equal((await runRoutineTurn("heartbeat", team, (await teamsRoutineChat(team, (await teamsRoutineLink(team))!, LAUNCH))!)).outcome, "silent");
  assert.match(w.seen(), /That channel is no longer available/);
  assert.equal(w.state.posts.length, 0);
});

test("a private check-in in Teams goes to an admin of that Teams team, and only runs there hear of it again", async t => {
  const w = await twoTeams(t), message = [{ tool: "message_admin", input: { text: "The weekly task failed." } }];
  w.state.gone = true;
  assert.equal((await w.run(LAUNCH, message)).outcome, "silent", "the admin is not in this Teams team");
  w.state.gone = false;
  assert.deepEqual((await w.run(LAUNCH, message)).delivered, [{ to: "dm" }]);
  assert.ok(w.state.posts[0]!.path.endsWith("/personal/activities"), w.state.posts[0]!.path);
  await w.run(LAUNCH);
  assert.match(w.prompts.at(-1)!.prompt, /already sent on your own[^]*The weekly task failed\./);
  await w.run(HR);
  assert.doesNotMatch(w.prompts.at(-1)!.prompt, /The weekly task failed/);

  const answered = (scope: "personal" | "channel", extra: Record<string, unknown> = {}) => dynamicEvaluate(proactive)(
    Object.assign(w.context(scope, extra), { turn: { id: "turn" }, memo: openMemos({ label: "proactive", sessionId: "session", scope: "turn" }).memo }));
  assert.match(JSON.stringify(await answered("personal")), /The weekly task failed/, "a reply in the private chat finds the message");
  assert.equal(await answered("channel"), null);
  await rememberTeamsProactivePost(w.room("channel"), "root", { kind: "heartbeat", text: "The import is stuck.", team: LAUNCH });
  assert.match(JSON.stringify(await answered("channel")), /The import is stuck/, "and one in the thread finds its post");
  assert.equal(await answered("channel", { teamsConversationId: "channel;messageid=other", teamsReplyToId: "other" }), null);
  assert.equal(await answered("channel", { teamsExternalFingerprint: "x" }), null);
});

test("runs take turns between the places where people wrote", async t => {
  const w = await twoTeams(t), next = async (withSlack = false) => (await nextTeamsPlaces(w.installed, "heartbeat", withSlack))[0] ?? null;
  assert.equal(await next(), null);
  assert.equal(await next(true), "slack");
  await noteTeamsActivity(w.installed, LAUNCH, 1_000);
  await noteTeamsActivity(w.installed, HR, 2_000);
  await noteTeamsActivity(w.installed, "19:left@thread.tacv2", 2_000);
  const visited: (string | null)[] = [];
  for (let at = 3_000; at < 6_000; at += 1_000) {
    const place = await next(true);
    visited.push(place);
    await markTeamsPlaceChecked(w.installed, place!, "heartbeat", at);
  }
  assert.deepEqual(visited.toSorted(), [HR, LAUNCH, "slack"].toSorted(), "each once, and no team Setall has left");
  assert.equal(await next(), null, "nobody wrote since");
  assert.equal((await nextTeamsPlaces(w.installed, "workflow_discovery", false)).length, 2, "the other routine has its own turns");
  await noteTeamsActivity(w.installed, HR, 9_000);
  assert.equal(await next(), HR);
});

test("a Teams team that does not open is skipped and does not block the others", async t => {
  const w = await twoTeams(t), { orgId } = w;
  await recordHumanActivity(orgId);
  await noteTeamsActivity(w.installed, HR, Date.now() - 3_000);
  await noteTeamsActivity(w.installed, LAUNCH, Date.now() - 2_000);
  await markTeamsPlaceChecked(w.installed, LAUNCH, "heartbeat", Date.now() - 4_000);
  const [row] = await db.insert(tables.proactiveRoutineState).values({ organizationId: orgId, kind: "heartbeat", nextEligibleAt: new Date(Date.now() - 1_000) }).returning();
  for (const status of [404, 500]) {
    w.unreachable.set(HR, status);
    w.steps.push([{ tool: "list_channels", input: {} }], quiet);
    const [due] = await db.update(tables.proactiveRoutineState).set({ nextEligibleAt: new Date(Date.now() - 1_000), lastRunAt: null }).where(eq(tables.proactiveRoutineState.id, row!.id)).returning();
    assert.equal(await runDueRoutine(due!), "silent");
    assert.match(w.seen(), /Teams team “Launch”/);
    assert.deepEqual(await nextTeamsPlaces(w.installed, "heartbeat", false), [], "both count as visited");
    // Both have new messages again, and the one that does not open is first in line.
    for (const [index, team] of [HR, LAUNCH].entries()) {
      await markTeamsPlaceChecked(w.installed, team, "heartbeat", 1 + index);
      await noteTeamsActivity(w.installed, team);
    }
  }
  const [last] = await db.update(tables.proactiveRoutineState).set({ nextEligibleAt: new Date(Date.now() - 1_000), lastRunAt: null }).where(eq(tables.proactiveRoutineState.id, row!.id)).returning();
  w.unreachable.set(LAUNCH, 403);
  assert.equal(await runDueRoutine(last!), "no_activity");
});

test("Setall's own messages are recognized whatever the case of its app ID", async t => {
  const w = await twoTeams(t), ask = minutesAgo(90);
  const appId = process.env.TEAMS_APP_ID!;
  process.env.TEAMS_APP_ID = appId.toUpperCase();
  w.messages[PLANS] = [{ id: ask, text: "https://made-up.example/plan", app: appId }];
  const opened: string[] = [];
  t.mock.property(webNetwork, "pages", { kind: "custom", fetch: async ({ urls: [url] }) => {
    opened.push(url!);
    return [{ url: url!, requestedUrl: url, content: "Page text ".repeat(50) }];
  } });
  await w.run(LAUNCH, [{ tool: "read_channel", input: { channel: "Plans" } }], [{ tool: "web_fetch", input: { url: "https://made-up.example/plan" } }]);
  assert.ok(w.seen().includes("made-up.example/plan"));
  assert.deepEqual(opened, []);
});

test("a team with only Teams starts by itself once people write in a channel", async t => {
  const w = await twoTeams(t), { orgId } = w;
  const events = captureProductEvents(t);
  const row = () => db.query.proactiveRoutineState.findFirst({ where: { organizationId: orgId, kind: "heartbeat" } });
  await planRoutines(new Date());
  assert.equal(await row(), undefined);
  const hear = (id: string) => {
    const activity = {
      id, type: "message", text: "The import is stuck again", scope: "channel", tenantId: w.tenant, serviceUrl, isBotMentioned: false, attachments: [],
      conversation: { id: PLANS + ";messageid=" + id }, from: { id: w.peer.id, aadObjectId: w.peer.aadObjectId, name: "Alex" }, recipient: { id: "bot" },
      raw: { timestamp: new Date().toISOString(), channelData: { tenant: { id: w.tenant }, team: { id: LAUNCH, aadGroupId: randomUUID() }, channel: { id: PLANS } } },
    } as unknown as TeamsMessageActivity;
    const target = installedTeamsHandle(readTeamsSettings()!, { tenantId: w.tenant, serviceUrl, bot: { id: "bot" }, conversationType: "channel", conversationId: activity.conversation.id, replyToActivityId: id }, AbortSignal.timeout(20_000));
    return admitTeamsMessage(activity, target, async () => {});
  };
  assert.equal(await hear(minutesAgo(0)), null, "Setall only listens");
  assert.deepEqual(await nextTeamsPlaces(w.installed, "heartbeat", false), [LAUNCH]);
  await planRoutines(new Date());
  const started = await row();
  assert.ok(started?.nextEligibleAt, "planned in the time zone of the person who connected Teams");
  assert.equal((await routineTeam(orgId))!.timeZone, "Asia/Shanghai");
  const view = async () => (await routinesView({ organizationId: orgId, userId: w.userId, role: "admin" } as OrgActor, "en"))!;
  assert.deepEqual([(await view()).chatConnected, !!(await view()).items[0]!.nextEligibleAt], [true, true]);
  const due = async () => (await db.update(tables.proactiveRoutineState).set({ nextEligibleAt: new Date(Date.now() - 1_000) }).where(eq(tables.proactiveRoutineState.id, started!.id)).returning())[0]!;
  w.steps.push(quiet);
  assert.equal(await runDueRoutine(await due()), "silent");
  const { properties } = await events.next();
  assert.deepEqual([properties.outcome, properties.app], ["silent", "teams"]);
  await recordHumanActivity(orgId, new Date(Date.now() + 1_000));
  assert.equal(await runDueRoutine(await due(), new Date(Date.now() + 2_000)), "no_activity", "people wrote elsewhere, not in Teams");
  assert.equal(w.prompts.length, 1);
  process.env.WAKA_FLAG_TEAMS_CHANNEL = "nobody";
  assert.equal(await runDueRoutine(await due(), new Date(Date.now() + 3_000)), "no_channel");
  assert.equal((await view()).chatConnected, false);
});
