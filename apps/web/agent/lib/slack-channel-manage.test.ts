import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { db } from "@waka/db";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { inferApprovalLocale } from "../../lib/approval-copy";
import { SLACK_BOT_SCOPES } from "../../lib/slack-app-manifest";
import { invalidateSlackConnections } from "../../lib/slack-connection";
import manageTools, { slackChannelManageTools } from "../tools/slack_channel_manage";
import { slackWorkspace } from "./slack-room-fixture";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
after(() => db.$client.end());

type Channel = { id: string; name: string; is_member: boolean; is_private?: boolean; is_shared?: boolean; is_archived?: boolean };

async function setup(t: TestContext, source = "DDM") {
  invalidateSlackConnections();
  const workspace = await slackWorkspace(t);
  const ctx = workspace.makeContext(source);
  const team = ctx.channel.metadata.teamId;
  const person = (id: string, name: string, extra = {}) => ({ id, name, team_id: team, is_restricted: false,
    profile: { display_name: name[0].toUpperCase() + name.slice(1), email: `${name}@example.test` }, ...extra });
  const users = new Map<string, Record<string, unknown>>([
    person("USENDER", "sender", { is_admin: true, profile: { display_name: "Tom", email: workspace.userId + "@example.test" } }),
    person("UALICE01", "alice"), person("UBOB0001", "bob"), person("UGUEST01", "guest", { is_restricted: true }),
    person("UBOT0001", "helper", { is_bot: true }), person("UOTHER01", "other", { team_id: "TOTHER" }),
  ].map(user => [user.id, user]));
  const channels: Channel[] = [
    { id: "CSALES01", name: "sales", is_member: false }, { id: "CTEAM001", name: "team", is_member: true },
    { id: "CSECRET1", name: "plan", is_member: true, is_private: true }, { id: "CSHARED1", name: "partners", is_member: true, is_shared: true },
    { id: "COLD0001", name: "old", is_member: false, is_archived: true },
  ];
  const members = new Map([["CTEAM001", ["UBOT", "USENDER"]], ["CSECRET1", ["UBOT", "USENDER"]], ["CSHARED1", ["UBOT", "USENDER"]]]);
  const state = { scopes: SLACK_BOT_SCOPES.join(","), refuse: {} as Record<string, string>, offline: new Set<string>(), inviteErrors: {} as Record<string, string>, invitePartialOk: true, profileDelay: 0 };
  const calls: { op: string; fields: Record<string, string> }[] = [];
  const previous = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "slack.com") return previous(input, init);
    const op = url.pathname.split("/").at(-1)!;
    const fields = Object.fromEntries(new URLSearchParams(String(init?.body)));
    calls.push({ op, fields });
    if (state.offline.has(op) || state.offline.has(op + ":" + fields.user)) throw new Error("offline");
    if (state.refuse[op]) return Response.json({ ok: false, error: state.refuse[op] });
    const ok = (data: object) => Response.json({ ok: true, ...data });
    const channel = channels.find(({ id }) => id === fields.channel);
    switch (op) {
      case "auth.test": return Response.json({ ok: true }, { headers: state.scopes ? { "x-oauth-scopes": state.scopes } : {} });
      case "users.info": {
        const user = users.get(fields.user);
        if (state.profileDelay) await sleep(state.profileDelay, undefined, { signal: init?.signal ?? undefined });
        return user ? ok({ user }) : previous(input, init);
      }
      case "users.list": return ok({ members: [...users.values(), person("ULISTENER", "listener")] });
      case "conversations.list": return ok({ channels: channels.filter(c => !c.is_archived)
        .map(c => ({ is_channel: true, is_private: false, is_shared: false, ...c })) });
      case "conversations.info": return channel ? ok({ channel: { is_channel: true, is_private: false, is_shared: false, ...channel } }) : previous(input, init);
      case "conversations.members": return members.has(fields.channel) ? ok({ members: members.get(fields.channel) }) : previous(input, init);
      case "conversations.create": {
        const created = { id: "CNEW0001", name: fields.name, is_member: true, is_private: fields.is_private === "true" };
        channels.push(created);
        members.set(created.id, ["UBOT"]);
        return ok({ channel: created });
      }
      case "conversations.join":
        channel!.is_member = true;
        members.set(channel!.id, ["UBOT"]);
        return ok({ channel });
      case "conversations.invite": {
        const errors = [];
        for (const id of fields.users.split(",")) {
          if (state.inviteErrors[id]) errors.push({ user: id, ok: false, error: state.inviteErrors[id] });
          else members.get(fields.channel)!.push(id);
        }
        return errors.length ? Response.json({ ok: state.invitePartialOk, errors, ...(!state.invitePartialOk && { error: errors[0].error }) }) : ok({});
      }
      default: return previous(input, init);
    }
  });
  const writes = () => calls.filter(({ op }) => /^conversations\.(create|join|invite)$/.test(op)).map(({ op, fields }) => [op.split(".")[1], fields]);
  return { ...workspace, ctx, users, channels, members, state, calls, writes };
}

function propose(name: keyof typeof slackChannelManageTools, ctx: Awaited<ReturnType<typeof setup>>["ctx"], input: object) {
  const tool = slackChannelManageTools[name] as unknown as {
    approval: { request: (arg: unknown) => Promise<unknown>; prompt: (arg: unknown) => string; response: (arg: unknown) => { status: string } };
    execute: (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
  };
  const container = new ContextContainer();
  const run = <T>(work: () => T): T => contextStorage.run(container, work);
  const callId = randomUUID();
  return {
    tool,
    request: () => run(() => tool.approval.request({ session: ctx.session, callId, toolInput: input })),
    prompt: () => run(() => tool.approval.prompt({ callId })),
    execute: (extra = {}, approved = true) => run(() => tool.execute({ ...input, ...extra }, { ...ctx, callId, approval: approved ? {} : undefined })),
  };
}
const reason = (decision: unknown) => {
  assert.equal((decision as { type?: string }).type, "denied");
  return (decision as { reason: string }).reason;
};

test("creating a channel waits for approval, then adds the requester and named people", async t => {
  const f = await setup(t);
  const events = captureProductEvents(t);
  const draft = propose("create_slack_channel", f.ctx, { name: "#Launch-Plan", people: ["alice", "<@UBOB0001>", "@bob", "<@USENDER>"], language: "en" });
  assert.equal(await draft.request(), "user-approval");
  assert.equal(draft.prompt(), "Create a public Slack channel?\nChannel: #launch-plan\nPeople: Tom (you), Alice (@alice), Bob (@bob)\nAnyone in the workspace can find and join it.");
  assert.deepEqual(f.writes(), []);
  await assert.rejects(draft.execute({}, false), /approval/);
  await assert.rejects(draft.execute({ name: "other" }), /changed/);
  await assert.rejects(draft.execute({ isPrivate: true }), /changed/);
  assert.deepEqual(f.writes(), []);
  const result = await draft.execute();
  assert.deepEqual(result, { ok: true, status: "created", channel: "<#CNEW0001>", name: "launch-plan", isPrivate: false,
    members: ["Tom (@sender)", "Alice (@alice)", "Bob (@bob)"] });
  assert.deepEqual(f.writes().map(([op]) => op), ["create", "invite"]);
  assert.deepEqual(f.members.get("CNEW0001"), ["UBOT", "USENDER", "UALICE01", "UBOB0001"]);
  const event = await events.next();
  assert.equal(event.event, "waka_slack_channel_action_finished");
  const { action, visibility, outcome, people_band } = event.properties as Record<string, unknown>;
  assert.deepEqual([action, visibility, outcome, people_band], ["create", "public", "success", "two_to_five"]);
  assert.doesNotMatch(JSON.stringify(event), /launch-plan|CNEW|Alice|UALICE/i);
});

test("a private channel is created privately and only the requester can answer", async t => {
  const f = await setup(t);
  const draft = propose("create_slack_channel", f.ctx, { name: "预算-2027", isPrivate: true, language: "en" });
  assert.equal(await draft.request(), "user-approval");
  assert.equal(draft.prompt(), "Create a private Slack channel?\nChannel: #预算-2027\nPeople: Tom (you)");
  assert.equal(inferApprovalLocale(draft.prompt(), "zh"), "en", "a Chinese name keeps the English buttons");
  const actor = f.ctx.session.auth.current;
  assert.equal(draft.tool.approval.response({ request: { principal: actor }, response: { principal: actor } }).status, "allowed");
  assert.equal(draft.tool.approval.response({ request: { principal: actor }, response: { principal: { ...actor, principalId: "other" } } }).status, "rejected");
  assert.equal((await draft.execute()).isPrivate, true);
  assert.equal(f.writes()[0][1] && (f.writes()[0][1] as Record<string, string>).is_private, "true");
});

test("only workspace admins and owners can create a channel, checked before the card and again before creating it", async t => {
  const f = await setup(t);
  const message = "Only Slack workspace admins or owners can ask Waka to create channels, so workspace channel-creation rules are respected.";
  const role = (flags: object) => f.users.set("USENDER", { ...f.users.get("USENDER"), is_admin: false, is_owner: false, is_primary_owner: false, ...flags });
  const create = () => propose("create_slack_channel", f.ctx, { name: "launch", language: "en" });
  role({});
  assert.equal(reason(await create().request()), message);
  // A slow approval must not outlive the requester's role.
  role({ is_admin: true });
  const demoted = create();
  assert.equal(await demoted.request(), "user-approval");
  assert.doesNotMatch(demoted.prompt(), /admin|owner/i);
  role({});
  await assert.rejects(demoted.execute(), new RegExp(message.replace(".", "\\.") + " Nothing was changed in Slack"));
  assert.deepEqual(f.writes(), []);

  // Inviting people and joining stay open to every full member.
  const invite = propose("invite_to_slack_channel", f.ctx, { channel: "#team", people: ["bob"] });
  assert.equal(await invite.request(), "user-approval");
  assert.equal((await invite.execute()).status, "success");
  const join = propose("join_slack_channel", f.ctx, { channel: "#sales" });
  assert.equal(await join.request(), "user-approval");
  assert.equal((await join.execute()).status, "joined");
  assert.ok(!f.writes().some(([op]) => op === "create"));

  for (const flags of [{ is_owner: true }, { is_primary_owner: true }]) {
    role(flags);
    const draft = create();
    assert.equal(await draft.request(), "user-approval");
    assert.equal((await draft.execute()).status, "created");
  }
});

test("cards are localized", async t => {
  const f = await setup(t);
  for (const [language, heading] of [["zh", "创建公开的 Slack 频道？"], ["pt-BR", "Criar um canal público no Slack?"], ["de", "Öffentlichen Slack-Kanal erstellen?"]] as const) {
    const draft = propose("create_slack_channel", f.ctx, { name: "launch", language });
    assert.equal(await draft.request(), "user-approval");
    assert.ok(draft.prompt().startsWith(heading + "\n"));
    assert.equal(inferApprovalLocale(draft.prompt(), "en"), language);
  }
});

test("only full members can be invited, and unclear names are refused before approval", async t => {
  const f = await setup(t);
  f.users.set("UALICE02", { ...f.users.get("UALICE01"), id: "UALICE02", name: "alice2" });
  for (const [who, message] of [["<@UGUEST01>", /full members/], ["guest", /full member/], ["<@UBOT0001>", /full members/],
    ["<@UOTHER01>", /full members/], ["nobody", /matches "nobody"/], ["Alice", /Several people match "Alice"/]] as const) {
    assert.match(reason(await propose("create_slack_channel", f.ctx, { name: "launch", people: [who] }).request()), message);
  }
  for (const name of ["two words", "a".repeat(81), "a.b", "#"]) {
    assert.match(reason(await propose("create_slack_channel", f.ctx, { name }).request()), /channel names|Invalid tool arguments/);
  }
  // A person who becomes a guest after the card was shown is not added.
  const draft = propose("invite_to_slack_channel", f.ctx, { channel: "#team", people: ["bob"] });
  assert.equal(await draft.request(), "user-approval");
  f.users.set("UBOB0001", { ...f.users.get("UBOB0001"), is_restricted: true });
  await assert.rejects(draft.execute(), /full members/);
  assert.deepEqual(f.writes(), []);
});

test("an enterprise member's mention and user ID identify the same invitee", async t => {
  const f = await setup(t);
  const id = "W00000001";
  f.users.set(id, { ...f.users.get("UBOB0001"), id });
  const draft = propose("invite_to_slack_channel", f.ctx, { channel: "#team", people: [`<@${id}>`, id] });
  assert.equal(await draft.request(), "user-approval");
  assert.deepEqual(f.writes(), []);
  assert.equal((await draft.execute()).status, "success");
  assert.deepEqual(f.members.get("CTEAM001"), ["UBOT", "USENDER", id]);
});

test("an uppercase name is not mistaken for a user ID, and an ID without digits still works", async t => {
  const f = await setup(t);
  f.users.set("UWILL001", { ...f.users.get("UBOB0001"), id: "UWILL001", name: "william" });
  f.users.set("WABCDEFGH", { ...f.users.get("UBOB0001"), id: "WABCDEFGH", name: "grid" });
  const draft = propose("invite_to_slack_channel", f.ctx, { channel: "#team", people: ["WILLIAM", "WABCDEFGH"] });
  assert.equal(await draft.request(), "user-approval");
  assert.equal((await draft.execute()).status, "success");
  assert.deepEqual(f.members.get("CTEAM001"), ["UBOT", "USENDER", "UWILL001", "WABCDEFGH"]);
});

test("inviting to a public channel joins it first and keeps the approved channel", async t => {
  const f = await setup(t);
  const draft = propose("invite_to_slack_channel", f.ctx, { channel: "#sales", people: ["bob"], language: "zh" });
  assert.equal(await draft.request(), "user-approval");
  assert.equal(draft.prompt(), "邀请成员加入这个 Slack 频道？\n频道：#sales\n成员：Bob (@bob)\nWaka 会先加入这个频道。");
  // The name now belongs to another channel.
  f.channels[0].name = "sales-old";
  f.channels.push({ id: "CSALES02", name: "sales", is_member: false });
  assert.deepEqual(await draft.execute(), { ok: true, status: "success", channel: "<#CSALES01>", wakaJoined: true, members: ["Bob (@bob)"] });
  assert.deepEqual(f.writes().map(([op, fields]) => [op, (fields as Record<string, string>).channel]), [["join", "CSALES01"], ["invite", "CSALES01"]]);
});

test("private channels stay hidden from nonmembers and other rooms", async t => {
  const f = await setup(t);
  const input = { channel: "#plan", people: ["bob"], language: "en" };
  const draft = propose("invite_to_slack_channel", f.ctx, input);
  assert.equal(await draft.request(), "user-approval");
  assert.match(draft.prompt(), /They can read earlier messages/);
  f.members.set("CSECRET1", ["UBOT"]);
  await assert.rejects(draft.execute(), /No such channel/);
  const missing = reason(await propose("invite_to_slack_channel", f.ctx, { ...input, channel: "#does-not-exist" }).request());
  for (const channel of ["#plan", "CSECRET1", "<#CSECRET1>"]) {
    assert.equal(reason(await propose("invite_to_slack_channel", f.ctx, { ...input, channel }).request()), missing);
    assert.equal(reason(await propose("join_slack_channel", f.ctx, { channel }).request()), missing);
  }
  f.members.set("CSECRET1", ["UBOT", "USENDER"]);
  assert.match(reason(await propose("invite_to_slack_channel", f.makeContext("CROOM"), input).request()), /inside that channel or in a one-to-one DM/);
  assert.match(reason(await propose("invite_to_slack_channel", f.ctx, { ...input, channel: "#partners" }).request()), /not in shared channels/);
  assert.match(reason(await propose("join_slack_channel", f.ctx, { channel: "COLD0001" }).request()), /archived/);
  assert.match(reason(await propose("join_slack_channel", f.ctx, { channel: "#team" }).request()), /already in/);
  assert.deepEqual(f.writes(), []);
});

test("a channel name with a leading # stays a name even when it looks like an ID", async t => {
  const f = await setup(t);
  f.channels.push({ id: "CNEW0002", name: "customers", is_member: false });
  const draft = propose("join_slack_channel", f.ctx, { channel: "#CUSTOMERS" });
  assert.equal(await draft.request(), "user-approval");
  assert.match(draft.prompt(), /#customers/);
  assert.equal((await draft.execute()).channel, "<#CNEW0002>");
});

test("joining a public channel", async t => {
  const f = await setup(t);
  const draft = propose("join_slack_channel", f.ctx, { channel: "<#CSALES01|sales>", language: "en" });
  assert.equal(await draft.request(), "user-approval");
  assert.equal(draft.prompt(), "Let Waka join this Slack channel?\nChannel: #sales\nWaka can read messages there and replies when mentioned.");
  assert.deepEqual(await draft.execute(), { ok: true, status: "joined", channel: "<#CSALES01>" });
  assert.deepEqual(f.writes().map(([op]) => op), ["join"]);
});

test("an older connection is told to reconnect instead of getting a card", async t => {
  const f = await setup(t);
  const events = captureProductEvents(t);
  f.state.scopes = SLACK_BOT_SCOPES.filter(scope => !["channels:manage", "groups:write", "channels:join"].includes(scope)).join(",");
  assert.match(reason(await propose("create_slack_channel", f.ctx, { name: "launch" }).request()), /must reconnect Slack/);
  const event = await events.next();
  assert.deepEqual([event.properties?.outcome, event.properties?.reason], ["blocked", "permission"]);
  assert.match(reason(await propose("join_slack_channel", f.ctx, { channel: "#sales" }).request()), /must reconnect Slack/);
  // Without the header Slack itself decides.
  f.state.scopes = "";
  f.state.refuse["conversations.create"] = "missing_scope";
  const draft = propose("create_slack_channel", f.ctx, { name: "launch" });
  assert.equal(await draft.request(), "user-approval");
  assert.match(String((await draft.execute()).message), /must reconnect Slack/);
});

test("refusals, partial invitations and lost responses are reported as they are", async t => {
  const f = await setup(t);
  const run = async (input: object) => {
    const draft = propose("create_slack_channel", f.ctx, input);
    assert.equal(await draft.request(), "user-approval");
    return draft.execute();
  };
  for (const [code, message] of [["name_taken", /already taken/], ["restricted_action", /admin can change/], ["fatal_error", /fatal_error/]] as const) {
    f.state.refuse["conversations.create"] = code;
    const result = await run({ name: "launch" });
    assert.deepEqual([result.ok, result.error], [false, code]);
    assert.match(String(result.message), message);
    assert.match(String(result.message), /^The requester approved this on the card, but Slack refused it\./);
  }
  f.state.refuse = {};
  f.state.offline.add("conversations.create");
  assert.equal((await run({ name: "launch" })).error, "unconfirmed");
  assert.ok(!f.writes().some(([op]) => op === "invite"));
  f.state.offline.clear();

  f.state.inviteErrors.UBOB0001 = "user_is_restricted";
  const partial = await run({ name: "launch", people: ["alice", "bob"] });
  assert.deepEqual([partial.ok, partial.members, partial.notAdded], [true, ["Tom (@sender)", "Alice (@alice)"], ["Bob (@bob)"]]);
  assert.match(String(partial.message), /^The requester approved this on the card, but Slack did not add everyone\./);
  f.state.inviteErrors = {};

  // Alice is already there, so Slack's reason for her must not be given for Bob.
  f.members.get("CTEAM001")!.push("UALICE01");
  f.state.inviteErrors = { UALICE01: "already_in_channel", UBOB0001: "ura_max_channels" };
  for (const ok of [true, false]) {
    f.state.invitePartialOk = ok;
    const mixed = propose("invite_to_slack_channel", f.ctx, { channel: "#team", people: ["alice", "bob"] });
    assert.equal(await mixed.request(), "user-approval");
    const reported = await mixed.execute();
    assert.deepEqual([reported.members, reported.alreadyMembers, reported.notAdded], [["Alice (@alice)"], ["Alice (@alice)"], ["Bob (@bob)"]]);
    assert.match(String(reported.message), /ura_max_channels/);
    assert.doesNotMatch(String(reported.message), /already_in_channel/);
  }
  // Everyone is in the channel afterwards, so this is a success that names who was there before.
  f.state.inviteErrors = { UALICE01: "already_in_channel" };
  const both = propose("invite_to_slack_channel", f.ctx, { channel: "#team", people: ["alice", "bob"] });
  assert.equal(await both.request(), "user-approval");
  assert.deepEqual(await both.execute(), { ok: true, status: "success", channel: "<#CTEAM001>",
    members: ["Alice (@alice)", "Bob (@bob)"], alreadyMembers: ["Alice (@alice)"] });
  // Waka stays in a channel it joined even if the invitation is refused.
  f.state.refuse["conversations.invite"] = "cant_invite";
  const refused = propose("invite_to_slack_channel", f.ctx, { channel: "#sales", people: ["bob"] });
  assert.equal(await refused.request(), "user-approval");
  const kept = await refused.execute();
  assert.deepEqual([kept.ok, kept.status, kept.wakaJoined, kept.notAdded], [false, "failed", true, ["Bob (@bob)"]]);
  f.state.refuse = {};
  f.state.inviteErrors = {};

  // The channel exists even when nobody could be confirmed in it.
  f.state.offline.add("conversations.invite").add("conversations.members");
  const lost = await run({ name: "launch-2" });
  assert.deepEqual([lost.ok, lost.status, lost.members, lost.unconfirmed], [true, "created", [], ["Tom (@sender)"]]);
});

test("a slow profile does not void an approval, and a failed recheck says nothing changed", async t => {
  const f = await setup(t);
  const slow = propose("invite_to_slack_channel", f.ctx, { channel: "#team", people: ["alice"] });
  assert.equal(await slow.request(), "user-approval");
  f.state.profileDelay = 900;
  assert.equal((await slow.execute()).status, "success");
  f.state.profileDelay = 0;

  const draft = propose("invite_to_slack_channel", f.ctx, { channel: "#team", people: ["bob"] });
  assert.equal(await draft.request(), "user-approval");
  const before = f.writes().length;
  f.state.offline.add("users.info:UBOB0001");
  await assert.rejects(draft.execute(), /could not verify everyone.*Nothing was changed in Slack\. Tell the person why/);
  assert.equal(f.writes().length, before);
});

test("guests, Slack Connect rooms and scheduled runs cannot manage channels", async t => {
  const f = await setup(t);
  const tools = (ctx: unknown) => dynamicEvaluate(manageTools)(ctx);
  assert.deepEqual(Object.keys(await tools(f.ctx)).sort(), ["create_slack_channel", "invite_to_slack_channel", "join_slack_channel"]);
  const scheduled = f.makeContext("CROOM");
  scheduled.session.auth.current = { ...scheduled.session.auth.current, attributes: { ...scheduled.session.auth.current.attributes, ...{ scheduledOccurrenceId: "run" } } };
  assert.equal(await tools(scheduled), null);
  assert.match(reason(await propose("create_slack_channel", scheduled, { name: "launch" }).request()), /approval/);
  f.users.set("USENDER", { ...f.users.get("USENDER"), is_restricted: true });
  assert.equal((await propose("create_slack_channel", f.ctx, { name: "launch" }).request() as { type?: string }).type, "denied");
  f.room.external = true;
  assert.equal(await tools(f.makeContext("CROOM")), null);
});
