import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { bounded, until, type Tool } from "../slack/observe";
import { contains } from "../user-cases/fixture";
import { action, mailbox } from "../user-cases/mail";
import { task } from "../user-cases/schedules";
import { buttons, telegram } from "../user-cases/telegram";
import { everyday } from "./fixture";

/** Tools that only a person in the chat gives Waka. */
const INTERACTIVE = ["schedule_task", "workspace_settings", "user_settings", "connector_set_tool_permissions", "connector_manage_account", "goal"];

export default defineEval<typeof config>({
  description: "A scheduled run that reaches a step needing approval asks its creator in their private chat, waits, and goes on in the same turn with the tools it had.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 180_000,
  async test(t) {
    await everyday(t, async f => {
      const lock = await f.setup.pool.connect();
      try {
        await bounded(lock.query("SELECT pg_advisory_lock(hashtext('eval-reminders'))"), "schedule lock", f.signal);
        const owner = await f.member(), web = await f.web(owner), mail = await mailbox(f, owner, "Reports");
        const team = await mailbox(f, owner, "Team reports", true);
        const send = (to: string, account = "Reports"): Tool => ({ toolName: action, input: { actionId: "gmail.send_email", account, scope: account === "Reports" ? "personal" : "team", language: "en",
          input: { to, subject: "Weekly numbers", body: "42 orders." } } });
        const recurring = async (visibility = "personal") => {
          const row = await task(f, owner, visibility, undefined, "web", "Numbers", "Mail the weekly numbers. " + f.key);
          await f.sql(`UPDATE reminder SET kind='interval',"everyMinutes"=1440 WHERE id=$1`, row.id);
          return row.id;
        };
        let minute = Math.floor(Date.now() / 60000) - 20;
        /** Runs the task now. Each step is what the model does next. `offered`: the tools of each model call. */
        const run = async (id: string, steps: (Tool[] | string)[]) => {
          const due = new Date(++minute * 60000).toISOString(), start = f.models.length, offered: string[] = [];
          await f.sql('UPDATE reminder SET "nextRunAt"=$1,"localStart"=$1 WHERE id=$2', due, id);
          f.script = (_, i, data) => {
            offered.push(((data.tools ?? []) as { name: string }[]).map(tool => tool.name).sort().join());
            return steps[i - start] ?? "Done.";
          };
          const { sessionIds } = await bounded(f.t.target.dispatchSchedule("reminders"), "run", f.signal);
          const session = f.sessions.get(sessionIds[0]!) ?? f.t.target.attach(sessionIds[0]!);
          f.sessions.set(sessionIds[0]!, session);
          return { session, offered, turn: await bounded(session.nextTurn(), "run", f.signal) };
        };
        const cards = () => f.sql<{ cache_key: string }>("SELECT cache_key FROM chat_state_cache WHERE key_prefix='scheduled-budget' AND position($1 in value)>0", owner.orgId);
        const click = (card: string, optionId: string) => web.send("[answer]", { answer: { interactionId: card, optionId } });
        const ran = (turn: { toolCalls: readonly { name: string; status: string }[] }) => turn.toolCalls.filter(call => call.name === action).map(call => call.status);
        /** Runs the task up to its card, answers it and waits for the rest of the same turn. */
        const asked = async (id: string, steps: (Tool[] | string)[], answer: (card: string) => Promise<unknown>) => {
          const { session, offered, turn } = await run(id, steps), [card] = await cards();
          f.check([turn.interactions.filter(i => i.status === "open").length, Boolean(card)], "the card exists when the run pauses", [1, true]);
          const next = bounded(session.nextTurn(), "answered step", f.signal);
          await answer(card!.cache_key);
          const rest = await next;
          await until("settlement", async () => !(await cards()).length, f.signal);
          return { rest, offered, card: card!.cache_key };
        };

        const job = await recurring(), boss = "boss@example.test";
        const once = await asked(job, [[send(boss)], "Sent the numbers."], async card => {
          f.check(mail.attempts().length, "nothing is sent before the answer", 0);
          const { messages } = await web.history();
          f.check(contains(messages, "has a step that needs your approval") && contains(messages, boss), "the card is in the private chat");
          f.check((await click(card, "once")).status, "the click is accepted", 200);
        });
        f.check(ran(once.rest), "the approved call runs", ["completed"]);
        f.check(mail.attempts().length, "one email is sent", 1);
        f.check(once.offered.length === 2 && once.offered[1] === once.offered[0], "the resumed turn has the same tools");
        f.check(once.offered.join().split(",").filter(name => INTERACTIVE.includes(name)), "and none that need a person in the chat", []);
        await click(once.card, "once");
        f.check(mail.attempts().length, "a second click sends nothing", 1);

        const declined = await asked(job, [[send(boss)], [send("team@example.test")], "Only the numbers are ready."], card => click(card, "dont-allow"));
        f.check(declined.rest.interactions.some(i => i.status === "open"), "a refused step is not asked about again in the same run", false);
        f.check(declined.offered.length, "the model goes on after the refusal", 3);
        f.check(mail.attempts().length, "a refused step sends nothing", 1);

        const expired = await asked(job, [[send(boss)], "The email was not sent."], async card => {
          await f.sql("UPDATE chat_state_cache SET expires_at=now()-interval '1 minute' WHERE key_prefix='scheduled-budget' AND cache_key=$1", card);
          await bounded(f.t.target.dispatchSchedule("reminders"), "expiry", f.signal);
        });
        f.check([expired.offered.length, mail.attempts().length], "an unanswered step is skipped and the run delivers the rest", [2, 1]);

        const consents = (id: string) => f.sql<{ fixed: object; variable: string[] }>('SELECT fixed,variable FROM reminder_tool_consent WHERE "reminderId"=$1', id);
        await asked(job, [[send(boss)], "Sent the numbers."], card => click(card, "always"));
        f.check(await consents(job), "the task keeps the approval", [{ fixed: { to: boss }, variable: ["subject", "body"] }]);
        const later = await run(job, [[send(boss)], "Sent the numbers."]);
        f.check([ran(later.turn), (await cards()).length, mail.attempts().length], "a later run sends without a card", [["completed"], 0, 3]);

        const shared = await recurring("org");
        const forTeam = await asked(shared, [[send(boss, "Team reports")], "Sent the numbers."], card => click(card, "always"));
        f.check([ran(forTeam.rest), team.attempts().length, (await consents(shared)).length], "a team task asks its creator the same way", [["completed"], 1, 1]);

        const { ensureChat, telegramThreadId } = await import("@waka/db");
        const tg = await telegram(f, owner), report = await task(f, owner, "personal", undefined, "telegram", "Numbers", "Mail the weekly numbers. " + f.key);
        const chat = await ensureChat({ organizationId: owner.orgId, platform: "telegram", channelId: telegramThreadId(tg.chatId), threadRootId: owner.memberId, chatType: "p2p" });
        await f.sql(`UPDATE reminder SET kind='interval',"everyMinutes"=1440,"chatId"=$2 WHERE id=$1`, report.id, chat.id);
        const before = mail.attempts().length, posted = () => tg.calls("sendMessage").find(call => call.input.reply_markup)!;
        await asked(report.id, [[send(boss)], "Sent the numbers."], () => tg.click(buttons(posted()).actions[0]!, posted().id));
        f.check(mail.attempts().length - before, "a click in Telegram sends one email", 1);
        // Only a real server hands the adapter the view that it gets in production.
        await until("Telegram card", () => tg.calls("editMessageText").length > 0, f.signal);
        const { input } = tg.calls("editMessageText").at(-1)!;
        f.check([input.message_id, input.reply_markup?.inline_keyboard, input.text.includes(boss), input.text.endsWith("Approved for this time.")],
          "the card keeps what was asked, shows the choice and loses its buttons", [posted().id, [], true, true]);
      } finally {
        try { await lock.query("SELECT pg_advisory_unlock(hashtext('eval-reminders'))"); } finally { lock.release(); }
      }
    });
  },
});
