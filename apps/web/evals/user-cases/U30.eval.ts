import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { bounded, until } from "../slack/observe";
import { contains, id, protocol, type Case } from "./fixture";
import { action, mailbox, message } from "./mail";
import { task } from "./schedules";

// Keep the signed Web POST and its SSE renderer. Supply a delivery stream at
// the Eve boundary so the unscoped deltas arrive in a deterministic order.
async function interleaved(f: Case) {
  const { channel } = await import("../../agent/channels/web");
  const post = channel.routes.find(r => r.method === "POST");
  if (!post) throw new Error("No Web POST");
  const web = await f.web(await f.member()), deliveryId = id(), turnId = id();
  const own = id(), continuation = id(), foreign = id(), other = id();
  const work: Promise<unknown>[] = [];
  const delivery = { deliveryId, sessionId: id(), async *stream() {
    yield { type: "delivery.consumed", data: { deliveryId, turnId } };
    yield { type: "content.delta", scope: { turnId }, data: { partId: "a", kind: "text", delta: own } };
    yield { type: "content.delta", scope: { turnId: other }, data: { partId: "b", kind: "text", delta: foreign } };
    yield { type: "content.delta", data: { partId: "b", delta: "foreign continuation" } };
    yield { type: "content.delta", data: { partId: "a", delta: continuation } };
    yield { type: "turn.settled", data: { turnId, outcome: "completed" } };
  } };
  const request = new Request(f.setup.slack.origin + "/eve/v1/web", { method: "POST",
    headers: { cookie: web.cookie, origin: f.setup.slack.origin, "content-type": "application/json" },
    body: JSON.stringify({ id: "chat", messages: [{ id: id(), role: "user", parts: [{ type: "text", text: "Read status" }] }] }) });
  const response = await post.handler(request, { from: () => ({ send: async () => delivery }),
    waitUntil: (p: Promise<unknown>) => work.push(p) } as never);
  const text = await bounded(response.text(), "interleaved SSE", f.signal);
  await Promise.all(work);
  f.check(response.ok && text.includes(own) && text.includes(continuation), "own scoped and continuation deltas rendered");
  f.check(!text.includes(foreign) && !text.includes("foreign continuation"), "foreign part and continuation excluded");
}

async function dispatch(f: Case, branch: "active" | "approval" | "task") {
  const actor = await f.member(), web = await f.web(actor), isolated = branch === "task";
  const title = "Report " + id(), interactive = id(), scheduled = id();
  const job = await task(f, actor, "personal", isolated ? "task" : "conversation", "web", title, "Check " + f.key);
  const gate = f.gate(), box = await mailbox(f, actor, "Outbox"), index = f.models.length;
  const parked = branch === "approval" ? await web.park([{ toolName: action,
    input: { ...message(1), scope: "personal", account: box.account } }], "Send email") : null;
  f.script = async prompt => {
    if (prompt.includes(title)) return scheduled;
    if (!parked) await gate.hold(f.signal);
    return interactive;
  };
  const running = parked ? null : web.send("Interactive " + f.key);
  try {
    if (!parked) await bounded(gate.entered, "interactive Web request", f.signal);
    const active = await web.active(), session = parked?.session ?? f.t.target.attach(active.sessionId);
    const due = new Date((Math.floor(Date.now() / 60000) - 1) * 60000).toISOString();
    await f.sql('UPDATE reminder SET "nextRunAt"=$1,"localStart"=$1 WHERE id=$2', due, job.id);
    const { sessionIds } = await bounded(f.t.target.dispatchSchedule("reminders"), "Web schedule dispatch", f.signal);
    const runs = await f.sql<{ id: string; segment: string; status: string }>(
      `SELECT o.id,m.id AS segment,o.status FROM reminder_occurrence o JOIN message m ON m."turnId"=o."messageId"
       WHERE o."reminderId"=$1 AND o."scheduledAt"=$2 AND m."chatId"=$3 AND m.role='assistant'`, job.id, due, job.chatId);
    if (runs.length !== 1 || !runs[0].segment || sessionIds.length !== 1) throw new Error("Expected one Web occurrence and session");
    const [run] = runs, [sessionId] = sessionIds;
    f.check(run.status === "executed" && (sessionId !== session.id) === isolated, branch + " occurrence and destination");
    f.check(await web.active(), branch + " interactive target unchanged", active);
    if (!isolated) f.check(f.models.length, branch + " no generation while interactive turn pending", index + 1);
    if (parked) f.check(session.pendingInteractions.length === 1 &&
      session.pendingInteractions[0].interactionId === parked.pending.interactionId && !box.attempts().length, "approval remains open");
    const scheduledSession = isolated ? f.t.target.attach(sessionId) : session;
    const observe = () => bounded(scheduledSession.nextTurn(), branch + " scheduled result", f.signal);
    const separate = isolated ? await observe() : null;
    gate.release();
    const reply = await (running ?? web.send("Deny"));
    const user = await bounded(session.nextTurn(), branch + " interactive settlement", f.signal);
    f.check(user.status === "completed" && user.reply === interactive && !box.attempts().length, branch + " interactive result without send");
    f.check(reply.status === 200 && reply.text.includes(interactive) && !reply.text.includes(scheduled), branch + " isolated interactive SSE");
    const result = separate ?? await observe();
    f.check(result.status === "completed" && result.reply === scheduled && !result.interactions.length, branch + " separate scheduled reply");
    const events = scheduledSession.events;
    const admitted = events.flatMap(e => e.type === "delivery.admitted" && e.data.principal?.issuer === "scheduled:" + run.id ? [e.data] : []);
    const source = admitted[0]?.source;
    f.check(admitted.length === 1 && admitted[0].principal?.id === actor.userId && !!source &&
      "scheduleId" in source && source.scheduleId === "reminders",
      branch + " exact scheduled principal");
    if (parked) f.check(events.some(e => e.type === "interaction.settled" && e.data.interactionId === parked.pending.interactionId &&
      e.data.outcome === "declined"), "user denial settles the original approval");
    if (!isolated) {
      const settled = events.findIndex(e => e.type === "turn.settled" && e.data.turnId === active.turnId);
      const consumed = events.findIndex(e => e.type === "delivery.consumed" && e.data.deliveryId === admitted[0]?.deliveryId &&
        e.data.turnId !== active.turnId);
      f.check(settled >= 0 && consumed > settled, branch + " queued until interactive settlement");
    }
    const segment = await until("scheduled Web persistence", async () => (await f.sql(
      "SELECT status,parts FROM message WHERE id=$1 AND status <> 'unknown'", run.segment))[0], f.signal);
    const history = (await web.history()).messages.filter(m => m.role === "assistant");
    f.check(f.models.slice(index).filter(p => p.includes(title)).length, branch + " one scheduled inference", 1);
    f.check(segment.status === "done" && contains(segment.parts, scheduled) && !contains(segment.parts, interactive),
      branch + " scheduled result recorded");
    f.check(history.filter(m => contains(m.parts, scheduled)).length === 1 &&
      history.some(m => m.id === run.segment && contains(m.parts, scheduled) && !contains(m.parts, interactive)) &&
      history.filter(m => contains(m.parts, interactive)).length === 1, branch + " independent saved replies");
  } finally { gate.release(); await running; }
}

export default defineEval<typeof config>({
  description: "Web schedules queue behind active turns and approvals without leaking into their streams.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { reminderSender } = await import("../../agent/schedules/reminders");
      const { memberAuth } = await import("../../agent/lib/whatsapp-auth");
      const actor = await f.member(), occurrenceId = id(), threadId = id();
      const sent: { turnPolicy: string; idempotencyKey: string }[] = [];
      const send = reminderSender((() => ({ send: async (_: string, options: typeof sent[number]) => sent.push(options) })) as never);
      await send({ occurrenceId, title: "Report", text: "Check", auth: memberAuth("waka-web", actor, { scheduledOccurrenceId: occurrenceId }),
        target: { ...actor, organizationId: actor.orgId, chatRowId: id(), threadId, platform: "web" } });
      f.check(sent.length === 1 && sent[0].turnPolicy === "queue" && sent[0].idempotencyKey === occurrenceId, "queue by occurrence");
      const lock = await f.setup.pool.connect();
      try {
        await lock.query("SELECT pg_advisory_lock(hashtext('eval-reminders'))");
        for (const branch of ["active", "approval", "task"] as const) await dispatch(f, branch);
      } finally {
        try { await lock.query("SELECT pg_advisory_unlock(hashtext('eval-reminders'))"); }
        finally { lock.release(); }
      }
      await interleaved(f);
    });
  },
});
