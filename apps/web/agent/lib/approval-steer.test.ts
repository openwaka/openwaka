import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { approvalItemId, db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import { sessions } from "eve/server";

import { withDetails } from "@waka/protocol/approval-details";
import { approveConnectorTarget, heldForDetails, pinnedDigest, rememberConnectorTarget } from "../../lib/connector-approval-target";
import { answering, approvalShown, installApprovalSteering } from "./approval-steer";
import { memberAuth, MEMBER_AUTHENTICATORS } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
const { registerInProcessRuntime } = requireEve("#execution/hosts.js");
after(() => db.$client.end());

test("the installed Eve patch exposes fixed-session answers and replies", () => {
  assert.equal(typeof sessions.respond, "function", "Restore sessions.respond when upgrading Eve");
  assert.equal(typeof sessions.reply, "function", "Restore sessions.reply when upgrading Eve");
});

// Raw channel view at interaction.opened, including the order in which Eve consumes a steer.
async function fixture(t: TestContext, channel: typeof MEMBER_AUTHENTICATORS[number] = "waka-web", pinned?: string) {
  const owner = memberAuth(channel, { orgId: "team", userId: "user", memberId: "member" });
  const auth = { ...owner, attributes: { ...owner.attributes, sender: "reply" } as Record<string, string> };
  const session = { id: "session-" + randomUUID(), auth: { current: auth } };
  const prior = {
    interactionId: "a", subject: { callId: "before" }, introducedAt: 6, closedAt: 9, status: "settled",
    outcome: "withdrawn", reason: "superseded-by-message",
    request: { kind: "approval", prompt: "Send it?", options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] },
  };
  const current = { interactionId: "b", subject: { callId: "after" }, introducedAt: 15, status: "open", request: structuredClone(prior.request) };
  const reply = { parts: [{ kind: "text", text: "go ahead please" }], introducedAt: 8, consumedAt: 10, turnId: "turn", principal: { type: "user", id: "user" }, source: { channel } };
  const before = { callId: "before", owner: { runId: "first" }, capability: { kind: "tool", name: "invite" },
    input: { date: { hour: 14, day: 1 }, to: ["a", "b"] }, introducedAt: 4, status: "settled" };
  const repeat = { ...structuredClone(before), callId: "after", owner: { runId: "second" },
    input: { to: ["a", "b"], date: { day: 1, hour: 14 } }, introducedAt: 13, status: "requested" };
  const view = { session: {}, turns: { turn: { status: "running", introducedAt: 1 } }, calls: { before, after: repeat },
    interactions: { a: prior, b: current }, deliveries: { reply } };
  const ctx = { state: {}, session, view };
  const cards: string[] = [];
  const submitted: { sessionId: string; command: { auth: object; payload: unknown } }[] = [];
  let refuse = false;
  t.after(registerInProcessRuntime({
    async dispatchSession(input: typeof submitted[number]) {
      if (refuse) throw new Error("dispatch failed");
      submitted.push(input);
      return { status: "accepted", sessionId: input.sessionId };
    },
  }));
  const payload = { auth, message: "go ahead please", state: { wakaTypedText: "go ahead please" } };
  const adapter: {
    deliver(input: object, ctx: object): unknown;
    "interaction.opened"(event: { data: typeof current; scope: object }, ctx: object): unknown;
    committed(line: object, ctx: object): unknown;
  } = {
    deliver(input) { return input; },
    "interaction.opened"(event) { cards.push(event.data.interactionId); },
    committed() {},
  };
  installApprovalSteering(adapter, async (_session, _turn, _card, _prompt, words) => words === "go ahead please" ? "approve" : "ask");
  const pin = (callId: string, target: string) =>
    rememberConnectorTarget("task-run-target", "team", "user", JSON.stringify([session.id, callId]), target);
  if (pinned) await pin("before", pinned);
  await adapter["interaction.opened"]({ data: prior, scope: { turnId: "turn" } }, ctx);
  assert.deepEqual(cards.splice(0), ["a"]);
  approvalShown(ctx.state, { id: session.id, auth: { current: owner } }, "a", "en");
  const steer = () => adapter.deliver(payload, ctx);
  const open = () => adapter["interaction.opened"]({ data: current, scope: { turnId: "turn" } }, ctx);
  const commit = (type: string, data = {}) => adapter.committed({ facts: [{ type, data }] }, ctx);
  return { ctx, auth, view, reply, prior, current, before, repeat, payload, cards, submitted, pin, steer, open, commit, fail() { refuse = true; } };
}

for (const channel of MEMBER_AUTHENTICATORS) test(channel + " submits only the unchanged request with the typed responder", async t => {
  const f = await fixture(t, channel);
  await f.steer();
  assert.doesNotMatch(JSON.stringify(f.ctx.state), /go ahead/);
  await f.open();
  assert.equal(f.submitted.length, 1);
  assert.equal(f.submitted[0].sessionId, f.ctx.session.id);
  assert.deepEqual(f.submitted[0].command.auth, f.auth);
  assert.deepEqual(f.submitted[0].command.payload, { answers: [{ interactionId: "b", optionId: "approve" }] });
  const waiting = answering(f.ctx.state);
  assert.ok(waiting);
  await f.commit("interaction.opened", f.current);
  await f.commit("turn.paused", { turnId: "turn" });
  await f.commit("delivery.admitted", waiting);
  await f.commit("response.submitted", { ...waiting, responseId: "response" });
  await f.commit("response.admitted", { responseId: "response" });
  f.current.status = "settled";
  await f.commit("response.settled", { outcome: "applied" });
  assert.deepEqual(f.cards, []);
  assert.equal(answering(f.ctx.state), undefined);
  f.current.status = "open";
  await f.open();
  assert.equal(f.submitted.length, 1);
  assert.deepEqual(f.cards, ["b"]);
});

const blocked: Record<string, (f: Awaited<ReturnType<typeof fixture>>) => void> = {
  "question before an identical repeat": f => { f.reply.parts[0]!.text = "Who gets this?"; },
  "a programmatic repeat": f => { Object.assign(f.repeat, { owner: { turnId: "turn" } }); },
  "other member": f => { f.auth.attributes.memberId = "other"; },
  "other organization": f => { f.auth.attributes.orgId = "other"; },
  "other principal on the delivery": f => { f.reply.principal.id = "other"; },
  "unmentioned Slack reply": f => { f.auth.attributes.slackFollow = "true"; },
  "Slack message addressed to a colleague": f => { f.payload.state.wakaTypedText = "go ahead <@UOTHER>"; },
  "web introduction": f => { f.auth.attributes.webIntroduction = "true"; },
  "message that continues a run": f => { f.auth.attributes.continuesRun = "true"; },
  "missing verified Slack text": f => { f.payload.state.wakaTypedText = ""; },
  "scheduled run": f => { f.auth.attributes.scheduledOccurrenceId = "scheduled"; },
  "a question followed by the same model call": f => { f.reply.parts[0]!.text = "Who will receive it?"; },
  "an attachment alongside consent": f => { f.reply.parts.push({ kind: "file", text: "" }); },
  "a harness call after a typed reply": f => { Object.assign(f.repeat, { owner: { turnId: "turn" } }); },
  "scheduled delivery": f => { Object.assign(f.reply.source, { scheduleId: "task" }); },
  "subagent session": f => { Object.assign(f.view.session, { parent: {} }); },
  "relayed browser request": f => { Object.assign(f.current, { origin: { sessionId: "child" } }); },
  "sign-in": f => { f.prior.request.kind = f.current.request.kind = "sign-in"; },
  "usage budget": f => { f.prior.request.kind = f.current.request.kind = "budget"; },
  "new spending budget": f => { f.before.capability.name = f.repeat.capability.name = "aisa_set_budget"; },
  "scheduled spending budget": f => { for (const c of [f.before, f.repeat]) Object.assign(c.input, { aisaBudgetUsd: 10 }); },
  "budget choice": f => { f.auth.attributes.budgetInteraction = "b"; },
  "always approve": f => { f.auth.attributes.alwaysApprove = "b"; },
  "unified batch": f => { for (const c of [f.before, f.repeat]) { c.capability.name = "integration_execute"; Object.assign(c.input, { items: [] }); } },
  "unified permissions": f => { for (const c of [f.before, f.repeat]) { c.capability.name = "integration_manage"; Object.assign(c.input, { action: "update_permissions" }); } },
  "batch": f => { f.prior.request.prompt = f.current.request.prompt = "Send 2 emails?\n• first\n• second"; },
  "second open card": f => { Object.assign(f.view.interactions, { other: { ...f.prior, interactionId: "other" } }); },
  "other parallel call": f => { Object.assign(f.view.calls, { other: { ...f.repeat, callId: "other" } }); },
  "an email read after the reply": f => { Object.assign(f.view.calls, { read: { ...f.before, callId: "read", introducedAt: 12 } }); },
  "changed input": f => { f.repeat.input.date.hour = 15; },
  "a repeat that no longer asks first": f => { Object.assign(f.before.input, { askFirst: true }); },
  "changed array order": f => { f.repeat.input.to.reverse(); },
  "different tool": f => { f.repeat.capability.name = "delete"; },
  "changed prompt": f => { f.current.request.prompt = "Send two?"; },
  "changed options": f => { f.current.request.options[0].label = "Post"; },
  "changed session": f => { f.ctx.session.id = "other"; },
  "later turn": f => { f.reply.turnId = "other"; },
  "later delivery": f => { Object.assign(f.view.deliveries, { later: { introducedAt: 12 } }); },
  "settled by click": f => { f.prior.outcome = "accepted"; },
  "withdrawn for another reason": f => { f.prior.reason = "cancelled"; },
  "missing state": f => { f.ctx.state = {}; },
  "changed locale": f => { approvalShown(f.ctx.state, f.ctx.session, "a", "de"); },
  "missing projection": f => { Reflect.deleteProperty(f.ctx, "view"); },
  "missing call": f => { Reflect.deleteProperty(f.view.calls, "before"); },
  "unavailable input": f => { Reflect.deleteProperty(f.before, "input"); },
  "missing timestamp": f => { Reflect.deleteProperty(f.repeat, "introducedAt"); },
  "failed submission": f => f.fail(),
};
for (const [reason, change] of Object.entries(blocked)) test("show the card for " + reason, async t => {
  const f = await fixture(t, "waka-slack");
  change(f);
  await f.steer();
  await f.open();
  assert.deepEqual(f.submitted, []);
  assert.deepEqual(f.cards, ["b"]);
});

test("a private task discussion always shows the repeated card", async t => {
  const f = await fixture(t);
  f.auth.attributes.webThreadId = "web:member:discuss-one";
  await f.steer();
  await f.open();
  assert.deepEqual(f.submitted, []);
  assert.deepEqual(f.cards, ["b"]);
});

test("a typed yes answers an unchanged repeat that asks first again", async t => {
  const f = await fixture(t);
  for (const call of [f.before, f.repeat]) Object.assign(call.input, { askFirst: true });
  await f.steer();
  await f.open();
  assert.equal(f.submitted.length, 1);
  assert.deepEqual(f.cards, []);
});

for (const [target, answers] of [["same plan", 1], ["edited by a colleague", 0]] as const) test("a repeated request is answered only for the reviewed plan: " + target, async t => {
  const f = await fixture(t, "waka-web", "same plan");
  await f.pin("after", target);
  await f.steer();
  await f.open();
  assert.equal(f.submitted.length, answers);
  assert.deepEqual(f.cards, answers ? [] : ["b"]);
});

test("a typed yes to a list sent ahead of its card approves the identical repeat without the list again", async t => {
  const f = await fixture(t);
  f.prior.request.prompt = f.current.request.prompt = withDetails(["1. a", "2. b"], "Send an email?");
  const pin = (callId: string) => ["connector-action-target", "team", "user", JSON.stringify([f.ctx.session.id, callId])] as const;
  for (const callId of ["before", "after"]) await rememberConnectorTarget(...pin(callId), heldForDetails("{}"));
  Object.assign(f.ctx.state, { wakaPinned: { interactionId: "a", digest: await pinnedDigest("team", "user", f.ctx.session.id, "before") } });
  assert.equal(await approveConnectorTarget(...pin("after")), false);
  await f.steer();
  await f.open();
  assert.equal(f.submitted.length, 1);
  assert.deepEqual(f.cards, []);
  assert.equal(await approveConnectorTarget(...pin("after")), true);
});

for (const reason of ["later message", "turn end", "different action"]) test(reason + " consumes the opportunity", async t => {
  const f = await fixture(t);
  await f.steer();
  if (reason === "later message") await f.steer();
  if (reason === "turn end") await f.commit("turn.settled");
  if (reason === "different action") {
    f.repeat.input.date.hour = 15;
    await f.open();
    f.repeat.input.date.hour = 14;
  }
  await f.open();
  assert.deepEqual(f.submitted, []);
  assert.equal(f.cards.at(-1), "b");
});

for (const reason of ["refused", "failed", "applied but still open", "restart", "retry", "replayed commit"]) test("restore a hidden card after " + reason, async t => {
  const f = await fixture(t);
  await f.steer();
  await f.open();
  await f.commit("interaction.opened", f.current);
  if (reason !== "replayed commit") await f.commit("turn.paused", { turnId: "turn" });
  assert.deepEqual(f.cards, []);
  f.ctx.state = structuredClone(f.ctx.state);
  if (reason === "retry") await f.open();
  else if (reason === "replayed commit") await f.commit("interaction.opened", f.current);
  else if (reason === "restart") await f.commit("turn.paused", { turnId: "turn" });
  else await f.commit("response.settled", { outcome: reason.split(" ")[0] });
  assert.deepEqual(f.cards, ["b"]);
  assert.equal(f.submitted.length, 1);
  assert.equal(answering(f.ctx.state), undefined);
});

for (const [outcome, kept] of [["accepted", "approved"], ["withdrawn", "withdrawn"]] as const) test("Activity keeps a card answered in words as " + kept + " once its repeat is " + outcome, async t => {
  const f = await fixture(t);
  const [organizationId, userId, id] = [randomUUID(), randomUUID(), approvalItemId(f.ctx.session.id, "a")];
  await db.insert(tables.organization).values({ id: organizationId, name: "Team", slug: organizationId, createdAt: new Date() });
  await db.insert(tables.user).values({ id: userId, name: "Ada", email: userId + "@example.test" });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId, userId, role: "member", createdAt: new Date() });
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, organizationId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  // The hook wrote this when the message withdrew the first card.
  await db.insert(tables.activityItem).values({ id, organizationId, userId, kind: "approval", title: "Send it?", channel: "web", outcome: "withdrawn", at: new Date() });
  await f.steer();
  await f.open();
  Object.assign(f.current, { status: "settled", outcome });
  await f.commit("interaction.settled", { interactionId: "b" });
  assert.equal((await db.query.activityItem.findFirst({ where: { id } }))!.outcome, kept);
});
