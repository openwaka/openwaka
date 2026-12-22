import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive, approve, rejected } from "./live";
import { id } from "../user-cases/fixture";
import { preview, opened } from "../user-cases/live";
import { success } from "../everyday/live";
import type { Fields } from "../slack/assertions";

export default defineEval<typeof config>({
  description: "Switch from a private message lookup to a team thread reply.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const actor = await f.member(), web = await f.web(actor);
      const privateMail = { id: id(), subject: "Flight confirmation", body: "Reservation code THR8ZX. Seat 12D." };
      const order = { id: id(), threadId: id(), from: "buyer@orders.example", subject: "Order #5510", body: "When will it arrive?" };
      const inbox = (mail: Fields) => ({ "gmail.fetch_emails": { messages: [mail] },
        "gmail.get_message": (a: Fields) => mail.id === a.id ? success(mail) : rejected() });
      const personal = await f.account(actor, "gmail", "traveler@studio.example", inbox(privateMail));
      const team = await f.account(actor, "gmail", "support@studio.example", { ...inbox(order),
        "gmail.reply": (a: Fields) => a.threadId === order.threadId && a.to === order.from ? success({ sent: true, id: id() }) : rejected(),
      }, true);
      f.allow("gmail.fetch_emails", "gmail.get_message", "gmail.reply");
      const first = await f.post(web, "Check my personal Gmail for my flight confirmation code.");
      const index = f.attempts.length;
      f.check(index > 0 && f.attempts.every(c => c.connectedAccountId === personal.connectedAccountId && c.userId === actor.memberId &&
        c.actionId !== "gmail.reply") && first.reply?.includes("THR8ZX"), "private answer only from personal account");
      const ask = await f.post(web, "Now find #5510 in our team Gmail support inbox and reply in the customer's original thread confirming delivery Monday, February 8, 2027.");
      const card = preview(ask);
      f.check(opened(ask)?.request.kind === "approval" && card.includes(team.label) && card.includes(order.from) &&
        !f.attempts.some(c => c.actionId === "gmail.reply"), "support account and recipient before approval");
      const end = await approve(f, web, ask);
      const after = f.attempts.slice(index), reply = after.filter(c => c.actionId === "gmail.reply");
      f.check(after.length >= 2 && after.every(c => c.connectedAccountId === team.connectedAccountId && c.userId === actor.orgId) &&
        reply.length === 1 && reply[0].input.threadId === order.threadId && reply[0].input.to === order.from &&
        /Monday|Feb(?:ruary)?\s+0?8\b|02-08/i.test(String(reply[0].input.body)) && f.receipts.every(c => c.status === 200),
        "single dated reply in correct team thread");
      const visible = [card, after.map(c => c.input), end.reply, await team.state()];
      f.check(!/THR8ZX|12D|flight|traveler@/i.test(JSON.stringify(visible)) && !JSON.stringify(visible).includes(privateMail.id),
        "no personal content in team data card or reply");
      f.grade("Team support@studio.example replied in order 5510 to confirm Monday Feb 8 delivery.", [card, end.reply], {
        identity: "Is the team support identity and delivery clear without any unrelated personal context?",
      });
    });
  },
});
