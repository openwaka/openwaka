import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { after, test } from "node:test";
import { and, eq, like } from "drizzle-orm";
import { sessions } from "eve/server";
import { db, tables, webThreadId } from "@waka/db";

import { setActiveOrgResolverForTests, setSessionResolverForTests } from "../../lib/auth/session-user";
import { parseApprovalCardContent, parseChatPromptOptions, resolveChatMessagePrompt } from "@waka/protocol/web-chat";
import { closeScheduledBudget, scheduledBudgetId } from "./scheduled-budget";
import { askedStep } from "./scheduled-step-fixture";
import { scheduledToolsContext } from "./scheduled-tools-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { STEP_ANSWERS } from "./step-answers";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { SessionKey } = requireEve("#context/keys.js");
const cache = tables.chatStateCache;
after(async () => {
  setSessionResolverForTests();
  setActiveOrgResolverForTests();
  await db.$client.end();
});

test("a step's card in web chat takes one click, closes with what was chosen, and a comment's card keeps its own", async t => {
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
  const f = await slackWorkspace(t), { ctx } = await scheduledToolsContext(f, "web", "personal");
  setSessionResolverForTests(async () => f.userId);
  setActiveOrgResolverForTests(async () => f.orgId);
  const { default: web } = await import("../channels/web"), adapter = Reflect.get(web, "adapter"), session = ctx.session, threadId = webThreadId(f.memberId);
  const respond = t.mock.method(sessions, "respond", async () => ({}));
  const emit = (step: Awaited<ReturnType<typeof askedStep>>, event: { type: string }, current = session) => {
    const container = new ContextContainer();
    container.set(SessionKey, { ...current, sessionId: current.id });
    return contextStorage.run(container, () => adapter[event.type](event, { waitUntil: () => {}, state: {}, session: current, view: step.folded }));
  };
  const handler = (method: string) => Reflect.get(web.routes.find(route => route.method === method)!, "handler") as (request: Request, args: object) => Promise<Response>;
  const history = async () => (await (await handler("GET")(new Request("https://waka.example/eve/v1/web"), {})).json() as { messages: { id: string; role: string; parts: { text: string }[] }[] }).messages;
  const shown = async (id: string) => {
    const messages = (await history()).map(message => ({ id: message.id, role: message.role, text: message.parts[0]!.text }));
    messages.push({ id: "result", role: "assistant", text: "The report is done." });
    return resolveChatMessagePrompt({ messages, index: messages.findIndex(message => message.id === id), busy: false, waiting: false, promptHistory: {} })!;
  };

  for (const [text, always, saved, label] of [["once", true, false, "Only this time"], ["always", true, true, "Always for this task"], ["always", true, false, "Only this time"],
    [STEP_ANSWERS["dont-allow"], false, false, "Don't allow"], [STEP_ANSWERS.message, true, false, "Don't allow"], [STEP_ANSWERS.expired, true, false, null]] as const) {
    const step = await askedStep(session, { always });
    t.after(() => closeScheduledBudget(step.interactionId));
    await emit(step, step.opened);
    const message = (await history()).find(item => item.id === step.id)!;
    assert.ok(message, "the card is a message of its own");
    const prompt = parseChatPromptOptions(message.parts[0]!.text)!;
    assert.deepEqual(prompt.options.map(option => [option.label, option.answer!.optionId]),
      [["Only this time", "once"], ...(always ? [["Always for this task", "always"]] : []), ["Don't allow", "dont-allow"]]);
    const { heading, details } = parseApprovalCardContent(prompt.body);
    assert.deepEqual([heading, details.length, details[1]], ["“Report” has a step that needs your approval", 2, "All good"], "every line stays a line of its own");
    assert.equal((await shown(step.id)).disabled, false);
    if (saved) await step.saveAlways();
    await emit(step, step.settled(text));
    if (label) {
      const closed = await shown(step.id);
      assert.deepEqual([closed.disabled, closed.selectedLabel], [true, label], label);
    } else assert.ok(!(await history()).some(item => item.id === step.id), "a card nobody answered goes away, as the one about the time limit does");
    await closeScheduledBudget(step.interactionId);
  }

  // The answer to a comment's card has no text, and the page finds that card by its own ID.
  const commented = { ...session, id: randomUUID(), auth: { ...session.auth, current: { ...session.auth.current!, attributes: { ...session.auth.current!.attributes, eventRunId: randomUUID(), googleCommentFileId: "file" } } } };
  const comment = await askedStep(commented as never);
  await emit(comment, { type: "interaction.settled", data: { interactionId: comment.interactionId, outcome: "accepted", response: { optionId: "approve" } } } as never, commented as never);
  const answered = await db.select({ key: cache.cacheKey }).from(cache).where(and(eq(cache.keyPrefix, "web"), like(cache.cacheKey, "answered:%" + threadId)));
  assert.ok(answered.some(row => row.key.startsWith(`answered:${comment.interactionId}:`)));
  assert.ok(!answered.some(row => row.key.startsWith(`answered:${scheduledBudgetId(comment.interactionId)}:`)));
  assert.equal(respond.mock.callCount(), 0);
});
