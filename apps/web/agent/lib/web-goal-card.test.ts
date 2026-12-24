import { db, startGoal, tables, webConversationThreadId } from "@waka/db";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { after, before, test } from "node:test";

import { setActiveOrgResolverForTests, setSessionResolverForTests } from "../../lib/auth/session-user";
import { clearWaitingApprovals, listWaitingApprovals } from "../../lib/waiting-approvals";
import { parseChatPromptOptions } from "../../lib/web-chat";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { SessionKey } = requireEve("#context/keys.js");
const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");

const [orgId, userId, memberId, sessionId, turnId, interactionId] = Array.from({ length: 6 }, () => randomUUID());
const conversation = "goal-" + randomUUID();
const threadId = webConversationThreadId(memberId!, conversation);
const plan = "Start this goal?\nInterviews\nCredit cap · 3000\nDone when · Ten *booked*\nPlan\n1. Find people\n2. Book_calls\nAutomatic checks can only use accounts approved for this goal.\ngmail · ada@paperkite.example";

before(async () => {
  await db.insert(tables.organization).values({ id: orgId!, name: "Goal card", slug: orgId! });
  await db.insert(tables.user).values({ id: userId!, name: "Member", email: `${userId}@example.test`, emailVerified: true, timeZone: "UTC", locale: "en" });
  await db.insert(tables.member).values({ id: memberId!, organizationId: orgId!, userId: userId!, role: "member" });
  setSessionResolverForTests(async () => userId!);
  setActiveOrgResolverForTests(async () => orgId!);
});
after(async () => {
  setSessionResolverForTests();
  setActiveOrgResolverForTests();
  await clearWaitingApprovals({ orgId: orgId! });
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId!));
  await db.delete(tables.user).where(eq(tables.user.id, userId!));
  await db.$client.end();
});

test("a goal's plan card comes back from history word for word, with its time, and only its own click can carry a cap", async (t) => {
  // tsx loads the channel as CommonJS. Chat SDK exposes only its import condition.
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
  const { default: web } = await import("../channels/web");
  const adapter = Reflect.get(web, "adapter");
  const view = emptySessionView(), state = {};
  const auth = (attributes: Record<string, string> = {}) => memberAuth("waka-web", { orgId: orgId!, userId: userId!, memberId: memberId! }, { webThreadId: threadId, webMessageId: "m1", ...attributes });
  const session = { id: sessionId, sessionId, auth: { current: auth(), initiator: auth() }, turn: { id: turnId } };
  const fold = (type: string, data: object) => {
    const fact = { type, data, scope: { turnId } };
    foldLine(view, { facts: [fact] }, view.position, { retention: "operational" });
    return fact;
  };
  const emit = (type: string, data: object) => {
    const container = new ContextContainer();
    container.set(SessionKey, session);
    return contextStorage.run(container, () => adapter[type](fold(type, data), { waitUntil: () => {}, state, session, view }));
  };
  const open = async (id: string, prompt: string) => {
    const request = { kind: "approval", prompt, options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] };
    fold("call.requested", { callId: "call-" + id, owner: { runId: "run" }, capability: { kind: "tool", name: "goal" }, input: {} });
    await emit("interaction.opened", { interactionId: id, subject: { callId: "call-" + id }, request });
  };

  fold("turn.started", { turnId, follows: null, cause: { deliveryId: "d1" } });
  await open(interactionId!, plan);
  const started = Date.now();
  await emit("turn.paused", { turnId, awaiting: [{ interactionId }] });
  const read = Reflect.get(web.routes.find(route => route.method === "GET")!, "handler") as (request: Request, args: object) => Promise<Response>;
  const { messages } = await (await read(new Request(`https://waka.example/eve/v1/web?conversation=${conversation}`), {})).json() as
    { messages: { metadata: { at: string }; parts: { text: string }[] }[] };
  assert.equal(messages.length, 1);
  assert.ok(Math.abs(Date.parse(messages[0]!.metadata.at) - started) < 60_000, messages[0]!.metadata.at);
  const prompt = parseChatPromptOptions(messages[0]!.parts[0]!.text)!;
  assert.deepEqual(prompt.goal, {
    locale: "en", title: "Interviews", doneWhen: "Ten *booked*", steps: ["Find people", "Book_calls"], cap: 3000, shared: false,
    accounts: [{ provider: "gmail", label: "ada@paperkite.example" }],
  });
  assert.deepEqual(prompt.options.map(option => option.answer), ["approve", "deny"].map(optionId => ({ interactionId, optionId })));

  // Activity leads to where the card is: the page of a new goal, then the goal's, also after it ended.
  const waits = async (id: string) => (await listWaitingApprovals(orgId!, userId!)).find(card => card.interactionId === id)?.url;
  assert.equal(await waits(interactionId!), "/goals/new");
  await open("email", "Send this email?\nTo: pat@paperkite.example");
  const answer = async (id: string, optionId: string, goalCap: string) => Boolean(await adapter.deliver(
    { answers: [{ interactionId: id, optionId }], auth: auth({ goalCap }) }, { state, session, view }));
  for (const [id, option, cap] of [["email", "approve", "2500"], [interactionId!, "deny", "2500"], [interactionId!, "approve", "0"], [interactionId!, "approve", "1.5"], ["gone", "approve", "2500"]]) {
    assert.equal(await answer(id!, option!, cap!), false, `${id} ${option} ${cap}`);
  }
  assert.equal(await answer(interactionId!, "approve", "2500"), true);

  const goal = await startGoal({ app: "web", organizationId: orgId!, userId: userId!, memberId: memberId!, threadId }, { title: "Interviews", instruction: "Ten booked", plan: ["Find people"], capMicros: BigInt(1000) });
  await db.update(tables.reminder).set({ status: "completed" }).where(eq(tables.reminder.id, goal.id));
  for (const id of [interactionId!, "email"]) await emit("interaction.settled", { interactionId: id, outcome: "answered" });
  await open("thanks", "Send a thank-you note?");
  await emit("turn.paused", { turnId, awaiting: [{ interactionId: "thanks" }] });
  assert.equal(await waits("thanks"), `/goals/${goal.id}`);
});
