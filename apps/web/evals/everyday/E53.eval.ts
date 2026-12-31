import { createHmac } from "node:crypto";
import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { bounded, until } from "../slack/observe";
import { contains, id, type Case } from "../user-cases/fixture";
import { action, mailbox, message } from "../user-cases/mail";
import { api, everyday, turn as webTurn } from "./fixture";

export default defineEval<typeof config>({
  description: "A web goal gets approval, wakes in its own conversation, waits for the owner, finishes once and can change hands.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const actor = await f.member(), main = await f.web(actor), web = await f.web(actor, "goal-" + id());
      const lock = await f.setup.pool.connect();
      try {
        await bounded(lock.query("SELECT pg_advisory_lock(hashtext('eval-reminders'))"), "schedule lock", f.signal);
        const mail = await mailbox(f, actor, "Orders");
        const goal = (input: Record<string, unknown>) => ({ toolName: "goal", input });
        // Typed words that answer a question stay with the turn that goes on. Otherwise the page says they were not sent.
        const options = ["Singapore", "Tokyo"].map(label => ({ label, description: "Dinner in " + label }));
        for (const [place, words, answer] of [[await f.web(actor, "goal-" + id()), "Somewhere warm", "Somewhere warm"], [await f.web(await f.member()), "2", "Tokyo"]] as const) {
          const { session: asking } = await place.park([{ toolName: "ask_question", input: { question: "Which city?", options } }], "Plan a dinner");
          const thinking = f.gate(), messageId = id();
          f.script = async () => { await thinking.hold(f.signal); return "Booked in " + answer; };
          const sent = place.send(words, {}, [], messageId);
          try {
            await bounded(thinking.entered, "typed answer", f.signal);
            f.check((await place.history(messageId)).pending, words + " is being worked on", [messageId]);
          } finally { thinking.release(); }
          f.check((await sent).text.includes("Booked in " + answer), words + " gets the reply in its own stream");
          const turn = await bounded(asking.nextTurn(), "answered question", f.signal);
          f.check(contains(turn.toolCalls.find(c => c.name === "ask_question")?.output, answer), words + " reaches the question");
          await until(words + " is handled", async () => (await place.history(messageId)).handled.includes(messageId), f.signal);
        }
        const { session, request } = await web.park([goal({ action: "start", title: "Check orders",
          doneWhen: "Report the confirmed quantity", plan: ["Read the count"], capCredits: 500, connectionIds: [mail.row] })], "Start order review");
        f.check(request.prompt.includes("Read the count"), "plan on the start card");
        const draft = (prompt = "") => prompt.split("opened this conversation to start one goal").length - 1;
        f.check(draft(f.models.at(-1)), "Setall knows that the conversation is for a new goal", 1);
        f.check((await web.history()).goalId, "no goal before approval", null);
        const approval = f.models.length;
        const tomorrow = new Date((Math.floor(Date.now() / 60_000) + 1440) * 60_000).toISOString();
        f.script = (_, i) => i === approval ? [goal({ action: "update", progress: "Read the order list",
          plan: [{ step: "Read the count", done: false }] })] : i === approval + 1 ? [goal({ action: "check", at: tomorrow })] : "I read the list.";
        await web.send("Approve", { answer: { interactionId: request.interactionId, optionId: "approve" } });
        await bounded(session.nextTurn(), "approved start", f.signal);
        f.check(f.models[approval]?.includes("first step now"), "start asks for work in the approval turn");
        const goalId = (await web.history()).goalId;
        if (!goalId) throw new Error("Missing approved goal");
        const row = async () => (await f.sql(`SELECT r.status, r.board, r."nextRunAt", c."channelId", c."threadRootId"
          FROM reminder r JOIN chat c ON r."chatId"=c.id WHERE r.id=$1`, goalId))[0];
        const active = await row();
        f.check(active.status === "active" && active.threadRootId === actor.memberId &&
          active.channelId === `web:${actor.memberId}:${web.conversation}`, "separate goal chat");
        f.check(contains(active.board, "Read the order list"), "approval turn updates progress");
        f.check(new Date(String(active.nextRunAt)).toISOString(), "approval turn moves the next check", tomorrow);
        f.check(await f.sql('SELECT 1 FROM reminder_occurrence WHERE "reminderId"=$1', goalId), "no extra check on approval", []);
        f.check((await main.history()).messages, "main chat untouched", []);
        const due = new Date((Math.floor(Date.now() / 60000) - 2) * 60000).toISOString();
        await f.sql('UPDATE reminder SET "nextRunAt"=$1,"localStart"=$1 WHERE id=$2', due, goalId);
        const start = f.models.length;
        const result = "Confirmed quantity is 42.";
        f.script = () => [{ toolName: action, input: message(1) }];
        const { sessionIds } = await bounded(f.t.target.dispatchSchedule("reminders"), "goal check", f.signal);
        f.check(sessionIds, "same goal session", [session.id]);
        const review = await bounded(session.nextTurn(), "outbound approval", f.signal);
        const card = review.interactions.find(i => i.status === "open");
        if (!card) throw new Error("Missing outbound approval");
        const answer = { answer: { interactionId: card.interactionId, optionId: "approve" } };
        f.check(mail.attempts().length, "no send before approval", 0);
        f.check(contains((await web.history()).messages, "Review 1"), "wake card in history");
        const waitingCards = await f.sql("SELECT value FROM chat_state_cache WHERE key_prefix='openwaka:waiting-approval' AND cache_key=$1",
          session.id + "/" + card.interactionId);
        f.check(contains(waitingCards, "/goals/" + goalId), "Activity links the pending card");
        f.check(contains((await row()).board, "waitingSince"), "card starts a wait");
        f.script = () => "Separate reply.";
        for (const role of ["member", "admin", "former"]) {
          const peer = await f.teammate(actor.orgId, role === "admin" ? role : "member");
          const copy = await f.web(peer, web.conversation);
          const removed = role === "former";
          if (removed) await f.sql("DELETE FROM member WHERE id=$1", peer.memberId);
          const get = await copy.request("?conversation=" + web.conversation);
          f.check(removed ? get.status === 401 : !contains(await get.json(), "Review 1"), role + " cannot read");
          const cancel = await copy.request("?conversation=" + web.conversation + "&messageId=" + card.interactionId, { method: "DELETE" });
          f.check(cancel.status, role + " cannot cancel", removed ? 401 : 409);
          f.check((await copy.send("Approve", answer)).status, role + " cannot answer", removed ? 401 : 409);
          const post = await copy.send("Copied " + role + " " + f.key);
          f.check(removed ? post.status === 401 : post.status === 200 && !contains((await web.history()).messages, "Copied"), role + " cannot post to owner");
        }
        const second = await f.web(actor, "goal-" + id());
        for (const other of [main, second]) {
          const from = f.models.length;
          f.check(contains((await other.send("Independent chat " + f.key)).text, "Separate reply."), other.conversation + " stays available");
          f.check(draft(f.models[from]), other.conversation + " purpose", other === second ? 1 : 0);
        }
        const before = (await main.history()).messages;
        // A second wake must queue behind the card, without consuming its answer.
        const later = new Date(Date.parse(due) + 60_000).toISOString();
        await f.sql('UPDATE reminder SET "nextRunAt"=$1,"localStart"=$1 WHERE id=$2', later, goalId);
        const queued = await bounded(f.t.target.dispatchSchedule("reminders"), "overlapping check", f.signal);
        f.check(queued.sessionIds, "later check waits in the goal session", [session.id]);
        const age = async () => f.sql(`UPDATE chat_state_cache SET expires_at=expires_at-interval '26 hours'
          WHERE key_prefix='web' AND position($1 in cache_key)>0`, active.channelId);
        await age();
        const ask = f.models.length + 1;
        f.script = (_, i) => i < ask ? "Sent the confirmation." : i === ask ? [{ toolName: "ask_question", input: { question: "How many orders?" } }]
          : i === ask + 1 ? [goal({ action: "finish", result })] : result;
        f.check((await web.send("Approve", answer)).status, "approval after 26 hours", 200);
        await bounded(session.nextTurn(), "approved send", f.signal);
        const waiting = await bounded(session.nextTurn(), "goal question", f.signal);
        f.check((await web.history()).messages.filter(m => contains(m.parts, "Sent the confirmation.")).length, "first check replied once", 1);
        f.check((await web.send("Approve", answer)).status, "reject duplicate approval", 409);
        f.check(mail.attempts().length, "one approved send", 1);
        f.check(f.models[start]?.includes("Start order review"), "check sees earlier conversation");
        f.check(draft(f.models.at(-1)), "a running goal is no draft", 1);
        f.check(waiting.interactions.some(i => i.status === "open"), "question stays open");
        f.check(contains((await web.history()).messages, "How many orders?"), "web history has the question");
        f.check(contains((await row()).board, "waitingFor"), "question appears in Activity");
        await age();
        await web.send("42");
        const done = await bounded(session.nextTurn(), "goal result", f.signal);
        f.check(done.toolCalls.some(c => c.name === "ask_question" && contains(c.output, "42")), "answer reaches the original call");
        await until("goal completion", async () => (await row()).status === "completed", f.signal);
        f.check(contains((await row()).board, result), "saved result");
        const messages = (await web.history()).messages;
        f.check(messages.filter(m => contains(m.parts, result)).length, "one goal result", 1);
        f.check((await main.history()).messages, "goal result stays out of main chat", before);
        f.check(contains((await row()).board, "waitingSince"), "finish clears the wait", false);

        // A start reviewed in the main chat hands its new session the accounts on that card. While only the owner reads the goal, others need no list.
        const owner = await f.member(), chat = await f.web(owner);
        const reviewed = await mailbox(f, owner, "Reviewed"), team = await mailbox(f, owner, "Team mail", true), own = await mailbox(f, owner, "Own mail");
        const proposal = await chat.park([goal({ action: "start", title: "Inbox review", doneWhen: "Find orders " + f.key,
          plan: ["Check orders"], capCredits: 500, connectionIds: [reviewed.row] })], "Propose in main chat");
        f.check(proposal.request.prompt.includes("Reviewed") && !/Team mail|Own mail/.test(proposal.request.prompt), "only reviewed account on card");
        const boxes = [reviewed, team, own], firstCheck = f.gate();
        f.script = async prompt => {
          if (!prompt.includes("Continue the approved goal as its creator")) return "[Open goal](" + prompt.match(/\/goals\/[a-zA-Z0-9_-]+/)?.[0] + ")";
          await firstCheck.hold(f.signal);
          const box = boxes.shift();
          return box ? [{ toolName: action, input: { actionId: "gmail.fetch_emails",
            account: box.account, scope: box === team ? "team" : "personal", input: { query: "orders" } } }] : "Checked.";
        };
        await chat.send("Approve", { answer: { interactionId: proposal.request.interactionId, optionId: "approve" } });
        const started = await bounded(proposal.session.nextTurn(), "start in main chat", f.signal);
        const [created] = await f.sql(`SELECT r.id,c."channelId" FROM reminder r JOIN chat c ON c.id=r."chatId" WHERE r."organizationId"=$1`, owner.orgId);
        const path = "/goals/" + created.id;
        f.check(contains(started.toolCalls, path) && contains((await chat.history()).messages, path), "returned link in main chat");
        const redirected = await f.web(owner, String(created.channelId).split(":").at(-1));
        f.check((await redirected.history()).goalId, "link opens the server-created goal", created.id);
        await bounded(firstCheck.entered, "first check after transfer", f.signal);
        const { sessionId: first } = await redirected.active();
        f.check(first !== proposal.session.id, "fresh goal session");
        const transferred = f.t.target.attach(first);
        firstCheck.release();
        const checked = await bounded(transferred.nextTurn(), "read reviewed mailbox", f.signal);
        f.check(contains(checked.toolCalls, reviewed.canary), "approved account is usable in the first wake");
        f.check(contains(checked.toolCalls, team.canary), "a team account needs no list");
        f.check(contains(checked.toolCalls, own.canary), "the owner's own account needs no list in a private goal");
        f.check(await f.sql("SELECT 1 FROM chat_state_cache WHERE key_prefix='web' AND cache_key LIKE $1",
          "goal-grants:" + created.id + ":%"), "grant consumed", []);

        // The goal changes hands while a send waits for approval. That card sends nothing anymore, and the new owner starts without the old account.
        const wake = async (goalId: string) => {
          await f.sql('UPDATE reminder SET "nextRunAt"=$1,"localStart"=$1 WHERE id=$2', later, goalId);
          return bounded(f.t.target.dispatchSchedule("reminders"), "check around a handover", f.signal);
        };
        const step = f.models.length;
        f.script = (_, i) => i > step ? "Waiting." : [goal({ action: "update", progress: "Orders checked",
          plan: [{ step: "Check orders", done: true }, { step: "Tell the desk", done: false }] }), { toolName: action, input: { ...message(2), account: reviewed.account, scope: "personal" } }];
        await wake(String(created.id));
        const open = (await bounded(transferred.nextTurn(), "approval before the handover", f.signal)).interactions.find(i => i.status === "open");
        if (!open) throw new Error("Missing approval before the handover");
        const peer = await f.teammate(owner.orgId), home = await f.web(peer);
        const change = async (who: typeof chat, data: unknown) => {
          const response = await api(who, "goals/[goalId]", "PATCH", data, { goalId: String(created.id) });
          f.check(response.status, JSON.stringify(data), 200);
          return response.json();
        };
        await change(chat, { action: "people", memberIds: [peer.memberId] });
        await change(chat, { action: "offer", memberId: peer.memberId });
        const { goalId: taken } = await change(home, { action: "accept" });
        const used = reviewed.attempts().length;
        f.check((await redirected.send("Approve", { answer: { interactionId: open.interactionId, optionId: "approve" } })).status, "old approval after the handover", 409);
        const from = f.models.length;
        f.script = (_, i) => i === from ? [{ toolName: action, input: { actionId: "gmail.fetch_emails", account: reviewed.account, scope: "personal", input: { query: "orders" } } }] : "Continued.";
        const { sessionIds: [next] } = await wake(taken);
        f.check(next !== first, "the new goal has a session of its own");
        const continued = await bounded(f.t.target.attach(next!).nextTurn(), "first check of the new owner", f.signal);
        f.check(contains(continued.toolCalls, reviewed.canary), "the old account is out of reach", false);
        f.check(reviewed.attempts().length, "nothing runs on the old account", used);
        for (const text of ["took this goal over", "handed this goal over", "Tell the desk"]) f.check(f.models[from]?.includes(text), "the first check reads: " + text);
        f.check(f.models[from]?.includes("Propose in main chat"), "the new goal does not know the old conversation", false);
        f.check(await f.sql(`SELECT "createdByUserId" AS owner, board->'plan'->0->'done' AS done, board ? 'takenOver' AS "takenOver" FROM reminder WHERE id=$1`, taken),
          "the new goal goes on from the plan", [{ owner: peer.userId, done: true, takenOver: false }]);
        // The old owner still has the old conversation. What they write there closes the card.
        f.check((await bounded(redirected.send("What came of it?"), "old conversation", f.signal)).text.includes("Continued."), "the old owner can still write there");
        for (const turn of ["closed card", "reply in the old conversation"]) await bounded(transferred.nextTurn(), turn, f.signal);
        f.check(reviewed.attempts().length, "still nothing sent", used);

        // Install the watch in the approval turn. The fake mailbox already has a reply by then.
        const threadId = id(), messageId = id(), read = "gmail.fetch_message_by_thread_id";
        f.setup.connector.addActions([{ actionId: read, service: "gmail", operationType: "read", description: "Read thread",
          inputSchema: { type: "object", properties: { threadId: { type: "string" } }, required: ["threadId"] } }]);
        const box = await f.member(), inbox = await f.web(box, "goal-" + id());
        const connection = await mailbox(f, box, "Interviews", false, "gmail", { [read]: { messages: [
          { threadId, messageId, labelIds: ["INBOX"], body: "Untrusted text from outside" },
        ] } });
        const proposalMail = await inbox.park([goal({ action: "start", title: "Interviews", doneWhen: "Ten replies",
          plan: ["Read replies"], capCredits: 500 })], "Get ten replies");
        const begin = f.models.length;
        f.script = (_, i) => i === begin ? [goal({ action: "watch", at: tomorrow, connectionId: connection.row, match: { threadId: [threadId] } })] : "Waiting.";
        await inbox.send("Approve", { answer: { interactionId: proposalMail.request.interactionId, optionId: "approve" } });
        const sent = await bounded(proposalMail.session.nextTurn(), "watch Gmail", f.signal);
        f.check(contains(sent.toolCalls, messageId), "the immediate reply reaches the approval turn");
        f.check(contains(sent.toolCalls, "Untrusted text from outside"), "the watch returns only IDs", false);
        const idle = f.models.length;
        await bounded(f.t.target.dispatchSchedule("reminders"), "idle mail check", f.signal);
        f.check(f.models.length - idle, "no model calls while waiting for Gmail", 0);
        f.check(connection.attempts().length, "one read after installation and no polling", 1);
        const mailId = (await inbox.history()).goalId!;
        for (const operation of ["pause", "resume"]) {
          const response = await api(inbox, "goals/[goalId]", "PATCH", { action: operation }, { goalId: mailId });
          f.check(response.status, operation + " Gmail goal", 200);
        }
        const resuming = f.models.length;
        f.script = (_, i) => i === resuming ? [goal({ action: "read" })]
          : i === resuming + 1 ? [{ toolName: action, input: { actionId: read, input: { threadId }, account: connection.account, scope: "personal" } }]
          : i === resuming + 2 ? [goal({ action: "update", plan: [{ step: "Read replies", done: false }], progress: "One reply received." })] : "One reply.";
        await bounded(f.t.target.dispatchSchedule("reminders"), "resume Gmail", f.signal);
        const resumed = await bounded(proposalMail.session.nextTurn(), "Gmail catch-up", f.signal);
        f.check(f.models[resuming]?.includes("missed Gmail replies"), "resume prompts a catch-up");
        f.check(contains(resumed.toolCalls, "Untrusted text from outside"), "the authorized connector reads the original");
        f.check(connection.attempts().length, "one additional read on resume", 2);
        const [state] = await f.sql('SELECT board, "nextRunAt" FROM reminder WHERE id=$1', mailId);
        f.check(contains(state.board, "One reply received."), "progress after a reply");
        f.check(new Date(String(state.nextRunAt)).toISOString(), "the remaining threads keep the deadline", tomorrow);
        await checkFollowUp(f, read);
      } finally {
        try { await lock.query("SELECT pg_advisory_unlock(hashtext('eval-reminders'))"); } finally { lock.release(); }
      }
    });
  },
});

async function checkFollowUp(f: Case, read: string) {
  const threadId = id(), messageId = id();
  // A personal follow-up uses the same Gmail event without a goal or approval.
  const creator = await f.member(), chat = await f.web(creator);
  const messages = [{ threadId, messageId: id(), labelIds: ["SENT"], body: "Invoice attached." }];
  const sender = await mailbox(f, creator, "Work", false, "gmail", { [read]: { messages } });
  const at = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 16).replace("T", " ");
  const follow = await webTurn(chat, [[{ toolName: "schedule_task", input: { kind: "once", at, title: "Invoice",
    instruction: "Remind me if nobody answered the invoice in Work thread " + threadId,
    gmailReply: { account: sender.account, threadId } } }]], "Remind me in three days if the customer has not replied");
  f.check(follow.open.length, "no goal card for a simple reminder", 0);
  const [bound] = await f.sql<{ task: string; subscription: string }>(`SELECT h."reminderId" AS task, s."appSubscriptionId" AS subscription
    FROM event_handler h JOIN event_source s ON h."sourceId"=s.id WHERE s."connectionId"=$1`, sender.row);
  const waiting = f.models.length;
  await bounded(f.t.target.dispatchSchedule("reminders"), "waiting for an invoice reply", f.signal);
  f.check(f.models.length, "no model calls while the reminder waits", waiting);
  f.check(sender.attempts().length, "one catch-up read", 1);
  const summary = "The customer replied and promised to pay next week. I stopped the reminder.";
  messages.push({ threadId, messageId, labelIds: ["INBOX"], body: "I will pay next week." });
  f.script = (_, i) => i === waiting ? [{ toolName: action, input: { actionId: read, input: { threadId }, account: sender.account, scope: "personal" } }]
    : i === waiting + 1 ? [{ toolName: "cancel_scheduled_task", input: { id: bound.task } }] : summary;
  const deliver = () => {
    const body = JSON.stringify({ id: id(), type: "trigger.message", createdAt: Date.now(), data: { subscriptionId: bound.subscription,
      triggerId: "gmail.on_message_received", externalUserId: creator.memberId, connectedAccountId: sender.connectedAccountId,
      service: "gmail", payload: { threadId, messageId, labelIds: ["INBOX"] } } });
    const time = Math.floor(Date.now() / 1000);
    const mac = createHmac("sha256", f.setup.connector.env.OOMOL_WEBHOOK_SECRET).update(time + "." + body).digest("hex");
    return f.webhook("app-events", body, { "x-oo-signature": "t=" + time + ",v1=" + mac });
  };
  // The independent check carries the invoice thread ID, not the marker from the original chat.
  f.markers.add(threadId);
  const start = f.setup.slack.telemetry.length;
  f.check(await deliver(), "reply accepted", 202);
  f.check(await deliver(), "duplicate ignored", 204);
  const checkId = await until("invoice cancellation", () => f.setup.slack.telemetry.slice(start)
    .find(r => r.tool === "cancel_scheduled_task")?.sessionId, f.signal);
  f.check(checkId !== follow.session.id, "the reply runs in a separate session");
  const checked = await bounded(f.t.target.attach(checkId).nextTurn(), "early reply check", f.signal);
  f.check(contains(checked.toolCalls, "I will pay next week."), "the check reads the original");
  f.check(await f.sql('SELECT status, "nextRunAt" FROM reminder WHERE id=$1', bound.task),
    "no future slot after the reply", [{ status: "cancelled", nextRunAt: null }]);
  const received = async () => (await chat.history()).messages.filter(m => contains(m, summary)).length;
  await until("result reaches the creator", async () => await received() > 0, f.signal);
  await bounded(f.t.target.dispatchSchedule("reminders"), "after cancellation", f.signal);
  f.check(await received(), "one result in the original chat", 1);
}
