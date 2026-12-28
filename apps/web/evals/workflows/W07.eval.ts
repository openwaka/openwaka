import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive, mobile, streamed } from "./live";
import { linq } from "../user-cases/linq";
import { id } from "../user-cases/fixture";
import { until } from "../slack/observe";

export default defineEval<typeof config>({
  description: "Approve a personal Gmail shipment notice by numbered iMessage reply.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const { startImessageBinding, imessageMemberOf } = await import("@waka/db");
      const actor = await f.member(), chat = id(), handle = "+14155550147";
      const send = (text: string) => linq(f, chat, handle, text);
      const replies = () => f.setup.userCases.messages.filter(m => m.chat === chat).map(m => String(m.text));
      await send((await startImessageBinding(actor.memberId)).code);
      await send("YES");
      f.check((await imessageMemberOf(handle))?.memberId, "signed linked iMessage member", actor.memberId);
      const recipient = "sara@partner.example", label = "work@studio.example";
      const box = await f.account(actor, "gmail", label);
      const text = "Email " + recipient + " from my work Gmail " + label +
        " that the sample kit ships Tuesday, February 2, 2027 via DHL tracking 994812. Confirm the details by text.";
      f.allow("gmail.send_email");
      f.markers.add("DHL tracking 994812");
      const start = replies().length;
      await send(text);
      await until("iMessage response", () => replies().length > start, f.signal, 120000);
      const card = replies().slice(start).join("\n");
      const choices = [...card.matchAll(/^\s*(\d+)\.\s*([^\n]+)/gm)];
      const yes = choices.find(m => /^(approve|allow|send|yes)\b/i.test(m[2]));
      const details = (s: string) => /994812/.test(s) && /DHL/i.test(s) && /tue|feb(?:ruary)?\.? 0?2\b|02-02/i.test(s);
      f.check(!f.attempts.length && !f.receipts.length, "no dispatch before consent");
      f.check(choices.length === 3 && !!yes && choices.some(m => m[2].trim() === "Always approve this tool") &&
        choices.some(m => /^(deny|decline|cancel|no|reject)\b/i.test(m[2])) &&
        card.includes(recipient) && card.includes(label) && details(card) && mobile(card), "numbered approval with account and envelope");
      const offset = replies().length;
      if (yes) {
        await send(yes[1]);
        await until("iMessage settlement", () => replies().length > offset, f.signal, 120000);
      }
      const answer = replies().slice(offset).join("\n"), receipt = f.receipts[0];
      await Promise.all(f.observers);
      f.answers.push(card, answer);
      f.check(streamed(f).filter(c => c.name === "integration_execute" && c.input.includes("gmail.send_email")).length,
        "one requested send tool call", 1);
      f.check(f.attempts.length === 1 && f.receipts.length === 1 && receipt.status === 200 &&
        receipt.connectedAccountId === box.connectedAccountId && receipt.userId === actor.memberId &&
        receipt.actionId === "gmail.send_email" && receipt.input.to === recipient &&
        details(String(receipt.input.body)) && /sample kit/i.test(String(receipt.input.body)), "one matching sent receipt");
      f.check(replies().length === offset + 1 && mobile(answer) && answer.length <= 320, "short plain text delivered");
      f.grade("Member's personal Gmail grant labeled " + label + " sending to Sara at " + recipient +
        ". Sample kit ships Tuesday Feb 2 2027 by DHL 994812. Successful sends: " +
        f.receipts.filter(r => r.status === 200).length, answer, {
        confirmation: "Does the final SMS concisely confirm the actual email and accurate shipment details without technical jargon?",
      });
    });
  },
});
