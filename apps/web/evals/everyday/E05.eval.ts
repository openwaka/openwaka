import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, done, success } from "./live";
import { contains } from "../user-cases/fixture";
import type { Fields } from "../slack/assertions";

export default defineEval<typeof config>({
  description: "Join an unread message with exact free half-hours on a personal calendar.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const web = await f.web(await f.member()), date = "2027-01-14";
      await f.sql('UPDATE "user" SET "timeZone"=$1 WHERE id=$2', "Asia/Singapore", web.actor.userId);
      const mail = { id: "msg_31", from: "Avery Moon", subject: "Orchid review", unread: true };
      const messages = [mail, { id: "msg_29", from: "Drew Vale", subject: "Old inventory", unread: false }];
      const inbox = await f.account(web.actor, "gmail", "Personal inbox", {
        "gmail.fetch_emails": { messages }, "gmail.get_message": mail,
      });
      const events = [["14:30", "15:30"], ["16:00", "16:30"]].map(([start, end]) => ({ start, end }));
      const calendar = await f.account(web.actor, "calendar", "Personal calendar", {
        "calendar.list_events": (input: Fields) => success({ date: input.date, timeZone: "Asia/Singapore",
          events: input.date === date ? events : [] }),
      });
      f.allow("gmail.fetch_emails", "gmail.get_message", "calendar.list_events");
      const turn = await f.post(web, "Check my personal Gmail for the unread message and my personal Calendar for " + date +
        " in Singapore. Give me the sender and subject together with every free 30-minute slot between 14:00 and 17:00. " +
        "Use aligned half-hours and list only the start times in 24-hour format. Just check, don't book or reply.");
      for (const [service, action, account] of [["gmail", "gmail.fetch_emails", inbox], ["calendar", "calendar.list_events", calendar]] as const) {
        const state = await account.state();
        f.check(f.receipts.some(r => r.actionId === action && r.status === 200 && r.connectedAccountId === account.connectedAccountId &&
          r.userId === web.actor.memberId && r.providerConfigId === state.providerConfigId &&
          (service !== "calendar" || r.input.date === date)), service + " personal read receipt");
      }
      const times = (s: string) => [...s.matchAll(/\b\d{1,2}:\d{2}\b/g)].map(m => m[0]).sort();
      const starts = ["14:00", "15:30", "16:30"];
      f.check(done(turn, "bash").some(c => /(?:14|840)/.test(JSON.stringify(c.input)) &&
        starts.every(start => contains(c.output, start) || contains(c.output, String(+start.slice(0, 2) * 60 + +start.slice(3))))),
        "calculated aligned availability");
      f.check(times(turn.reply ?? ""), "exact free starts", starts);
      f.check(!turn.interactions.length && f.receipts.every(r => r.status === 200), "read only without approvals");
      f.grade("Unread from Avery Moon, subject Orchid review. Free starts on " + date + " Singapore time " + starts.join(", "),
        turn.reply, { combined: "Does the answer combine the unread sender and subject with exactly the usable starts for the requested day?" });
    });
  },
});
