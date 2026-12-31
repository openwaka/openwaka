import { db, tables, webThreadId } from "@waka/db";
import { eq, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire, registerHooks } from "node:module";
import { after, before, test } from "node:test";

import { setActiveOrgResolverForTests, setSessionResolverForTests } from "../../lib/auth/session-user";
import { batchRows, webBatchCard } from "@waka/protocol/batch-selection";
import { withScript } from "@waka/protocol/script-approval";
import { MAX_REPLY_WAIT_MS, parseApprovalCardContent, parseChatPromptOptions, withoutNarration } from "@waka/protocol/web-chat";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { SessionKey } = requireEve("#context/keys.js");
const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");

const [orgId, userId, memberId, sessionId, turnId] = Array.from({ length: 5 }, () => randomUUID());
const threadId = webThreadId(memberId!);
const member = { orgId: orgId!, userId: userId!, memberId: memberId! };

before(async () => {
  await db.insert(tables.organization).values({ id: orgId!, name: "Running turn", slug: orgId! });
  await db.insert(tables.user).values({ id: userId!, name: "Member", email: `${userId}@example.test`, emailVerified: true, timeZone: "UTC", locale: "en" });
  await db.insert(tables.member).values({ id: memberId!, organizationId: orgId!, userId: userId!, role: "member" });
  setSessionResolverForTests(async () => userId!);
  setActiveOrgResolverForTests(async () => orgId!);
});
after(async () => {
  setSessionResolverForTests();
  setActiveOrgResolverForTests();
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId!));
  await db.delete(tables.user).where(eq(tables.user.id, userId!));
  await db.$client.end();
});

const save = (key: string, value: unknown) => db.execute(sql`INSERT INTO chat_state_cache (key_prefix, cache_key, value)
  VALUES ('web', ${key}, ${JSON.stringify(value)}) ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = excluded.value`);

test("history names the message Setall is working on, until its turn waits, ends or is too old to be alive", async (t) => {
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
  const { default: web, replyText } = await import("../channels/web");
  await t.test("live steps share one part, ignore nested calls and end before text or on cancellation", async () => {
    const request = (callId: string, name: string, extra = {}) => ({
      type: "call.requested", scope: { turnId },
      data: { callId, capability: { kind: "tool", name, label: "SECRET" }, owner: { runId: "run" }, ...extra },
    });
    const settle = (callId: string, outcome = "completed") => ({ type: "call.settled", scope: { turnId }, data: { callId, outcome } });
    const reply = async (room: { owner?: string; threadId: string } | undefined, ...events: object[]) => {
      const delivery = { sessionId, deliveryId: "sent", async *stream() {
        yield { type: "delivery.consumed", data: { deliveryId: "sent", turnId } };
        yield* events;
      } };
      return Array.fromAsync(replyText(delivery as never, { ...member, name: "Member", role: "member", locale: "zh" }, false, false, room));
    };
    const render = (...events: object[]) => reply(undefined, ...events);
    const text = (delta: string) => ({ type: "content.delta", scope: { turnId }, data: { kind: "text", partId: "example", delta } });
    const example = "Show <!-- notes --> here";
    const completed = { type: "content.completed", scope: { turnId },
      data: { kind: "text", partId: "example", phase: "reply", value: example } };
    for (const split of [0, 6, 7, 8, 9, example.length]) {
      const head = text(example.slice(0, split));
      const tail = text(example.slice(split));
      for (const events of [[head, tail, completed], [head, completed]]) {
        const answer = withoutNarration((await render(...events)).join(""));
        assert.equal(answer, "Show <!- - notes --> here");
      }
    }
    const mail = String.raw`Send 2 emails?
- First<br>Thanks &amp; regards
- Second<br>\<!-- notes --\> &lt;!--`;
    const batch = (await render({ type: "interaction.opened", scope: { turnId },
      data: { interactionId: "mail", request: { kind: "approval", prompt: mail,
        options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] } } })).join("");
    const preview = webBatchCard(parseChatPromptOptions(withoutNarration(batch))!.body);
    assert.ok(preview);
    assert.deepEqual(preview.rows, batchRows(mail)!.rows);
    assert.ok(!batch.includes("<!-- notes"));
    const source = "label = '<!-- notes -->'\nprint(label, '&lt;!--', '<!- -')  # 保留原文";
    const approval = { kind: "approval", prompt: withScript("Review <!-- notes -->?", source),
      options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] };
    const card = (await render({ type: "interaction.opened", scope: { turnId },
      data: { interactionId: "review", request: approval } })).join("");
    const { parseMarkdown, stringifyMarkdown } = await import("chat");
    for (const message of [card, stringifyMarkdown(parseMarkdown(card))]) {
      const prompt = parseChatPromptOptions(withoutNarration(message))!;
      assert.equal(prompt.kind, "approval");
      assert.deepEqual(prompt.options.map(o => o.answer?.optionId), ["approve", "deny"]);
      assert.ok(!prompt.body.includes("<!--"));
      const visible = parseApprovalCardContent(prompt.body);
      assert.equal(visible.heading, "Review <!- - notes -->?");
      assert.ok(visible.intro.includes(source));
    }
    const start = request("a", "publish_site");
    const chunks = await render(start,
      request("b", "private_agent", { capability: { name: "private_agent", kind: "agent" } }),
      request("nested", "read_file", { owner: { callId: "b" } }),
      request("hidden", "read_file", { capability: { name: "read_file", kind: "tool", hidden: true } }),
      request("control", "wait", { capability: { name: "wait", kind: "control" } }),
      settle("nested"), settle("b", "failed"), settle("a"),
      { type: "content.delta", scope: { turnId }, data: { kind: "text", partId: "answer", delta: "Done" } });
    const steps = chunks.filter(chunk => typeof chunk !== "string");
    assert.deepEqual(steps.map(step => step.title), ["正在搭建网站…", "正在处理子任务…", "正在搭建网站…", "思考中…", ""]);
    assert.ok(steps.every(step => step.type === "task_update" && step.id === "progress"));
    assert.equal(steps.at(-1)?.status, "complete");
    assert.equal(chunks.at(-1), "Done");
    assert.ok(!JSON.stringify(chunks).includes("SECRET"));
    for (const outcome of ["failed", "cancelled"]) {
      const stopped = await render(start, { type: "turn.settled", data: { turnId, outcome } });
      assert.deepEqual(stopped.filter(chunk => typeof chunk !== "string"), [steps[0], steps.at(-1)]);
    }
    // In a goal the card is read from history. An open step would look like a cut connection.
    const asked = await reply({ threadId }, start, { type: "interaction.opened", scope: { turnId }, data: { interactionId: "ask", request: { kind: "approval" } } });
    assert.deepEqual(asked, [steps[0], steps.at(-1)]);
  });
  const call = (method: string, query = "", args = {}) => Reflect.get(web.routes.find(route => route.method === method)!, "handler")(
    new Request(`https://waka.example/eve/v1/web${query}`, { method }), args as never) as Promise<Response>;
  const read = async () => (await call("GET")).json() as Promise<{
    messages: { id: string; role: string }[]; running?: { messageId: string; elapsedMs: number };
  }>;

  const view = emptySessionView();
  const fold = (type: string, data: object) => {
    const fact = { type, data, scope: { turnId } };
    foldLine(view, { facts: [fact] }, view.position, { retention: "operational" });
    return fact;
  };
  /** Send the channel the event Eve would, as the person whose message the turn took in last. */
  const emit = (type: string, data: object, attributes: Record<string, string>) => {
    const auth = memberAuth("waka-web", member, { webThreadId: threadId, ...attributes });
    const session = { id: sessionId, sessionId, auth: { current: auth, initiator: auth }, turn: { id: turnId } };
    const container = new ContextContainer();
    container.set(SessionKey, session);
    return contextStorage.run(container, () => Reflect.get(web, "adapter")[type](fold(type, data), { waitUntil: () => {}, state: {}, session, view }));
  };
  const take = async (id: string, attributes: Record<string, string> = { webMessageId: id }) => {
    if (attributes.webMessageId) await save(`receipt:${threadId}:${id}`, `${sessionId}:${id}`); // As the request that sent it does.
    fold("delivery.admitted", { deliveryId: id });
    await emit("delivery.consumed", { deliveryId: id, turnId, parts: [] }, attributes);
  };
  const settle = (id: string, outcome: string) => emit("delivery.settled", { deliveryId: id, turnId, outcome }, { webMessageId: id });

  fold("turn.started", { turnId, follows: null, cause: { deliveryId: "scheduled" } });
  await take("scheduled", { scheduledSegmentId: randomUUID() });
  assert.equal((await read()).running, undefined, "a scheduled run answers nobody in the chat");

  await take("first");
  const first = (await read()).running;
  assert.equal(first?.messageId, "first");
  assert.ok(first.elapsedMs >= 0 && first.elapsedMs < 60_000, String(first.elapsedMs));
  await take("detail");
  assert.equal((await read()).running?.messageId, "detail", "a message that joined the turn");

  const stop = async (id: string) => {
    const cancelled: unknown[] = [];
    const { status } = await call("DELETE", `?messageId=${id}`, {
      attachSession: (session: string) => ({ cancel: async (turn: object) => { cancelled.push([session, turn]); } }),
    });
    return [status, cancelled];
  };
  assert.deepEqual(await stop("detail"), [202, [[sessionId, { turnId }]]], "Stop works from what history reports");

  // Nothing reads the key of an offer again once it ran out, so a settled delivery clears it away.
  const offers = [["old", -1_000], ["open", 60_000]] as const;
  await db.insert(tables.chatStateCache).values(offers.map(([id, left]) => ({ keyPrefix: "web", cacheKey: `goal-offer:${sessionId}-${id}`, value: memberId!, expiresAt: new Date(Date.now() + left) })));
  for (const id of ["first", "detail"]) await settle(id, "awaiting-input");
  assert.deepEqual((await db.query.chatStateCache.findMany({ where: { cacheKey: { like: `goal-offer:${sessionId}-%` } } })).map(row => row.cacheKey), [`goal-offer:${sessionId}-open`]);
  assert.equal((await read()).running, undefined, "the turn waits for the person");
  assert.deepEqual(await stop("detail"), [409, []]);
  // Eve hands a question's answer to the turn as the person's earlier message.
  await take("answer", { webMessageId: "detail" });
  assert.equal((await read()).running?.messageId, "detail", "their answer resumed it");
  assert.deepEqual(await stop("detail"), [202, [[sessionId, { turnId }]]]);
  assert.deepEqual(await stop("answer"), [202, [[sessionId, { turnId }]]]);

  // A run that died records nothing more, so only the age of its mark can tell.
  const key = `active:${threadId}`;
  const [{ value }] = await db.execute<{ value: string }>(sql`SELECT value FROM chat_state_cache WHERE key_prefix = 'web' AND cache_key = ${key}`, "objects") as [{ value: string }];
  const { since, messageId, ...mark } = JSON.parse(value);
  await save(key, { ...mark, messageId, since: since - MAX_REPLY_WAIT_MS + 60_000 });
  assert.ok((await read()).running!.elapsedMs >= MAX_REPLY_WAIT_MS - 60_000);
  await save(key, { ...mark, messageId, since: since - MAX_REPLY_WAIT_MS });
  assert.equal((await read()).running, undefined, "it stops counting");
  await save(key, mark);
  assert.equal((await read()).running, undefined, "a mark from before this was recorded");
  await save(key, { ...mark, messageId, since });
  assert.equal((await read()).running?.messageId, "detail");

  // Hold the write of the reply: a page that opens now still has to wait for it.
  let settled!: Promise<unknown>;
  await db.transaction(async tx => {
    await tx.execute(sql`LOCK TABLE chat_state_lists IN SHARE ROW EXCLUSIVE MODE`);
    settled = emit("turn.settled", { turnId, outcome: "failed", error: { code: "model_failed", message: "The model failed." } }, { webMessageId: "detail" });
    await new Promise(resolve => setTimeout(resolve, 500));
    const saving = await read();
    assert.deepEqual([saving.messages.length, saving.running?.messageId], [0, "detail"], "the reply is not saved yet");
  });
  await settled;
  const ended = await read();
  assert.equal(ended.running, undefined, "the turn failed");
  assert.deepEqual(ended.messages.map(message => [message.role, message.id.startsWith("reply:detail:")]), [["assistant", true]], "and left its notice");
});
