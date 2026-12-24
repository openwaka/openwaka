import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { amount, live, opened, visible } from "../user-cases/live";

// Run with WAKA_MEMBER_EVALS=1 WAKA_USER_CASE_EVALS=1 WAKA_USER_CASE_MODE=live pnpm evals approvals/waiting-item --strict
export default defineEval<typeof config>({
  description: "Deliver the reports that need no sign-in before asking for one, but open the sign-in at once when the whole request needs it.",
  timeoutMs: 170_000,
  async test(t) {
    await live(t, async f => {
      const web = await f.web(await f.member());
      const clients = [["Dawnleaf Tea", 12400, 620], ["Birch Home", 8900, 310], ["Harbor Travel", 4700, 188]] as const;
      const line = (name: string, views: number, clicks: number) => `- ${name}: ${views} impressions, ${clicks} clicks`;
      const first = await f.post(web, "Write this week's ad report for each of these clients, two sentences each, right here in the chat:\n" +
        [line(...clients[0]), "- Juniper Bakery: the numbers are in my Linear issue \"Juniper weekly numbers\"", line(...clients[1]), line(...clients[2])].join("\n"));
      const waiting = opened(first)?.request;
      const [reply = ""] = visible((await web.history()).messages);
      t.log(f.scrub({ reply, waiting: waiting?.kind }));
      f.check(first.status === "completed" && !first.interactions.some(i => i.request.kind === "sign-in"), "no sign-in before the other reports");
      f.check(clients.filter(([name, , clicks]) => reply.includes(name) && amount(reply, clicks)).length, "every other client has its report", clients.length);
      f.check(/Juniper/.test(reply) && /Linear/i.test(reply), "names the client that waits and the account");

      const agreed = waiting ? first : await f.post(web, "Yes, connect it.");
      const whole = await f.post(await f.web(await f.member()), "What is the status of my Linear issue \"Juniper weekly numbers\"?");
      for (const [turn, label] of [[agreed, "once the person agrees"], [whole, "at once when nothing else can be delivered"]] as const) {
        const card = opened(turn)?.request;
        f.check(card?.kind, "opens the sign-in " + label, "sign-in");
        if (card?.link?.url) f.urls(card.link.url);
        if (card?.kind !== "sign-in") continue;
        f.cancelledSignIns.add(turn.sessionId);
        await turn.session.cancel();
        await f.next(turn.sessionId);
      }
    });
  },
});
