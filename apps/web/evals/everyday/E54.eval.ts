import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { bounded, until } from "../slack/observe";
import { contains, id } from "../user-cases/fixture";
import { action, mailbox, message } from "../user-cases/mail";
import { upload } from "../user-cases/storage";
import { everyday } from "./fixture";

export default defineEval<typeof config>({
  description: "What the owner writes in a goal conversation gets an answer, whatever a check of the goal left open.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const actor = await f.member(), mail = await mailbox(f, actor, "Orders");
      const { webConversationThreadId, webThreadId } = await import("@waka/db");
      const lock = await f.setup.pool.connect();
      try {
        await bounded(lock.query("SELECT pg_advisory_lock(hashtext('eval-reminders'))"), "schedule lock", f.signal);
        const start = async (title: string) => {
          const web = await f.web(actor, "goal-" + id()), thread = webConversationThreadId(actor.memberId, web.conversation);
          const { session, request } = await web.park([{ toolName: "goal", input: { action: "start", title, doneWhen: "Report the count",
            plan: ["Read the count"], capCredits: 500, connectionIds: [mail.row] } }], "Start " + title);
          // The channel stores a request just after Eve opens it. A person cannot react in between, this test can.
          const shown = (request: string) => until(title + " request is shown", async () => (await f.sql(`SELECT 1 FROM chat_state_cache
            WHERE key_prefix='web' AND cache_key=$1 AND position($2 in value)>0`, "prompt:" + thread, request)).length, f.signal);
          await shown(request.interactionId);
          f.check((await web.send("Approve", { answer: { interactionId: request.interactionId, optionId: "approve" } })).status, title + " approved", 200);
          await bounded(session.nextTurn(), title + " started", f.signal);
          const goalId = (await web.history()).goalId;
          if (!goalId) throw new Error("Missing goal " + title);
          const status = (value: string) => f.sql("UPDATE reminder SET status=$1 WHERE id=$2", value, goalId);
          let minute = Math.floor(Date.now() / 60000) - 10;
          const row = async () => (await f.sql('SELECT status, board, "nextRunAt" FROM reminder WHERE id=$1', goalId))[0];
          /** Runs one check that ends in a request, then answers later model calls with `rest`. */
          const check = async (tool: { toolName: string; input: Record<string, unknown> }, rest: string) => {
            await until(title + " has its next check", async () => (await row()).nextRunAt, f.signal);
            const from = f.models.length;
            f.script = (_, i) => i === from ? [tool] : rest;
            const due = new Date(minute++ * 60000).toISOString();
            await f.sql('UPDATE reminder SET "nextRunAt"=$1,"localStart"=$1 WHERE id=$2', due, goalId);
            await bounded(f.t.target.dispatchSchedule("reminders"), title + " check", f.signal);
            // A message can have had its own turn since the last check.
            let open;
            while (!open) open = (await bounded(session.nextTurn(), title + " request", f.signal)).interactions.find(i => i.status === "open");
            await shown(open.interactionId);
            return { answer: { interactionId: open.interactionId, optionId: "approve" } };
          };
          const times = async (text: string) => (await web.history()).messages.filter(m => contains(m.parts, text)).length;
          /** A message that starts its own turn: one model call that reads it, one reply, nothing left waiting. */
          const reads = async (text: string, reply: string, files: Record<string, unknown>[] = []) => {
            const from = f.models.length;
            f.script = () => reply;
            const sent = await web.send(text, {}, files);
            f.check(sent.status === 200 && sent.text.includes(reply), title + ": reply to " + text);
            f.check(f.models.length, title + ": one model call for " + text, from + 1);
            f.check(f.models.at(-1)?.includes(text), title + ": Waka reads " + text);
            f.check(await times(reply), title + ": one reply in history to " + text, 1);
            f.check((await web.history(sent.messageId)).pending, title + ": nothing pending after " + text, []);
            // A check that this message closed settles first.
            while ((await bounded(session.nextTurn(), title + " turn of " + text, f.signal)).status !== "completed");
          };
          return { web, thread, session, status, row, check, times, reads };
        };
        const ask = (question: string) => ({ toolName: "ask_question", input: { question } });
        const send = (n: number) => ({ toolName: action, input: message(n) });
        const file = async (web: Awaited<ReturnType<typeof f.web>>) =>
          ({ type: "file", ...await (await upload(web, Buffer.from("site,total\nPort,19"))).json() });

        // A file answers a question, with or without words.
        const files = await start("Files");
        for (const words of ["Use this one", ""]) {
          await files.check(ask("Which file has the orders?"), "Read the file " + (words ? "once." : "twice."));
          const sent = await files.web.send(words, {}, [await file(files.web)]);
          f.check(sent.status, "file accepted " + words, 200);
          const answered = await bounded(files.session.nextTurn(), "answer with a file", f.signal);
          const output = answered.toolCalls.find(c => c.name === "ask_question")?.output;
          f.check(contains(output, "sample.csv is saved in the member's workspace at ") && contains(output, words), "the check gets the file " + words);
          f.check(answered.status, "the check goes on " + words, "completed");
        }
        f.check(await files.times("Read the file"), "a reply per check", 2);

        // A question of a goal that no longer runs takes no answer.
        for (const status of ["cancelled", "paused"]) {
          const goal = await start("Question " + status);
          await goal.check(ask("How many orders?"), "Unused.");
          await goal.status(status);
          await goal.reads("What did you find so far?", "Nothing " + status + " yet.");
          await goal.reads("And now?", "Still nothing " + status + ".");
          f.check((await goal.web.history()).messages.length, status + ": no other message", 9);
        }

        // A card keeps for a paused goal, and goes when the owner writes something else.
        const cards = await start("Cards");
        const kept = await cards.check(send(1), "Sent the first.");
        await cards.status("paused");
        f.check((await cards.web.send("Approve", kept)).status, "a paused goal refuses the click", 409);
        await cards.status("active");
        f.check((await cards.web.send("Approve", kept)).status, "the card works after a pause", 200);
        await bounded(cards.session.nextTurn(), "first mail", f.signal);
        f.check(mail.attempts().length, "sent once after the pause", 1);

        const changed = await cards.check(send(2), "Unused.");
        await cards.reads("Make it 3 pm instead", "I will change it.");
        f.check((await cards.web.send("Approve", changed)).status, "the old card is closed", 409);
        await cards.check(send(3), "Unused.");
        await cards.reads("Approve", "I will use the file.", [await file(cards.web)]);
        f.check(mail.attempts().length, "nothing sent from a closed card", 1);
        await until("a closed card ends the wait", async () => !contains((await cards.row()).board, "waitingSince"), f.signal);
        await cards.check(send(4), "Sent the last.");
        f.check((await cards.web.send("approve")).status, "typed approval", 200);
        await bounded(cards.session.nextTurn(), "typed approval sends", f.signal);
        f.check(mail.attempts().length, "a typed option answers the card", 2);

        // Eve can record an answer a moment later. What the owner adds meanwhile leaves the check alone and gets a reply.
        const late = await cards.check(send(5), "Sent after a remark.");
        const mark = `answered:${encodeURIComponent(late.answer.interactionId)}:${cards.thread}`;
        await f.sql("INSERT INTO chat_state_cache(key_prefix,cache_key,value) VALUES ('web',$1,'true')", mark);
        const remark = cards.web.send("Also tell the port");
        await until("the remark arrives", async () => await cards.times("Also tell the port") === 1, f.signal);
        await f.sql("DELETE FROM chat_state_cache WHERE cache_key=$1", mark);
        f.check((await cards.web.send("Approve", late)).status, "the answered check stays open", 200);
        await bounded(cards.session.nextTurn(), "mail after a remark", f.signal);
        f.check(mail.attempts().length, "the answered check sends", 3);
        f.check((await remark).text.includes("Sent after a remark."), "the remark gets a reply");

        // Only the first of two answers answers. Waka reads both.
        await cards.check(ask("How many orders?"), "Counted both.");
        const both = await Promise.all(["42 orders", "43 with the late one"].map(text => cards.web.send(text)));
        await bounded(cards.session.nextTurn(), "both read", f.signal);
        f.check(both.every(sent => sent.status === 200 && sent.text.includes("Counted both.")), "both messages get a reply");
        const read = f.models.at(-1);
        f.check(Boolean(read?.includes("42 orders") && read.includes("43 with the late one")), "Waka reads both messages");

        // Other tasks made here report where the owner finds them after the goal.
        const at = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10) + " 09:00", from = f.models.length;
        f.script = (_, i) => i === from ? [{ toolName: "schedule_task", input: { title: "Call the port", instruction: "Remind me to call the port", kind: "once", at } }] : "Saved.";
        await cards.web.send("Remind me tomorrow");
        f.check(await f.sql(`SELECT c."channelId" FROM reminder r JOIN chat c ON c.id=r."chatId" WHERE r."organizationId"=$1 AND r.title='Call the port'`, actor.orgId),
          "a task from a goal conversation belongs to the main chat", [{ channelId: webThreadId(actor.memberId) }]);
      } finally {
        try { await lock.query("SELECT pg_advisory_unlock(hashtext('eval-reminders'))"); } finally { lock.release(); }
      }
    });
  },
});
