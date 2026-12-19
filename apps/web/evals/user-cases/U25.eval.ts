import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { createHmac } from "node:crypto";
import { id, protocol } from "./fixture";
import { batch, mailBatch, mailbox } from "./mail";
import { until } from "../slack/observe";

export default defineEval<typeof config>({
  description: "iMessage validates links, throttles errors and binds numeric choices to prompts.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { startImessageBinding, imessageMemberOf } = await import("@waka/db");
      const actor = await f.member(), box = await mailbox(f, actor, "Inbox");
      const chats = [id(), id(), id()], handle = (i: number) => "+1415555011" + i;
      const replies = (i: number) => f.setup.userCases.messages.filter(m => m.chat === chats[i]).map(m => m.text as string);
      async function send(i: number, text: string, group = false, line = process.env.LINQ_PHONE_NUMBER) {
        const now = new Date().toISOString(), key = "msg_" + id(), at = Math.floor(Date.now() / 1000).toString();
        const body = JSON.stringify({ api_version: "v3", event_type: "message.received", event_id: id(), created_at: now,
          data: { id: id(), direction: "inbound", service: "iMessage", sent_at: now,
            chat: { id: chats[i], is_group: group, owner_handle: { id: id(), handle: line, is_me: true, service: "iMessage" } },
            sender_handle: { id: id(), handle: handle(i), is_me: false, service: "iMessage" },
            parts: [{ type: "text", value: text }] } });
        const signature = createHmac("sha256", Buffer.from(process.env.LINQ_WEBHOOK_SECRET!.slice(6), "base64"))
          .update([key, at, body].join(".")).digest("base64");
        const status = await f.webhook("imessage", body, { "webhook-id": key, "webhook-timestamp": at, "webhook-signature": "v1," + signature });
        if (status !== 200) throw new Error("Linq intake " + status);
      }
      await send(0, f.key, false, "+14155550109");
      await send(0, f.key, true);
      await send(0, "");
      f.check(replies(0).length, "ignored line, group, empty", 0);
      await Promise.all([send(0, f.key), send(0, f.key)]);
      f.check(replies(0).length, "one daily notice", 1);
      for (let i = 0; i < 7; i++) await send(1, "IMSG-1234-5678-9012-345" + i);
      f.check(replies(1).filter(x => x.includes("wrong or expired")).length, "invalid replies", 5);
      f.check(replies(1).length === 6 && replies(1)[5].includes("Too many"), "limited once, then silent");
      for (const confirm of [false, true]) {
        await send(2, (await startImessageBinding(actor.memberId)).code);
        await send(2, confirm ? "YES" : "NO");
        const linked = await imessageMemberOf(handle(2));
        f.check(confirm ? linked?.memberId === actor.memberId : linked === null, "confirmed link " + confirm);
      }
      f.check(f.models.length, "no unlinked admissions", 0);
      for (const selection of ["1,3", "NONE"]) {
        const start = f.models.length, previous = replies(2).length;
        f.script = (_, i) => i === start ? [{ toolName: batch, input: mailBatch(box.account) }] : "Done.";
        await send(2, "Review " + f.key + " " + id());
        await until("numeric prompt", async () => replies(2).slice(previous).some(x => x.includes("Review 3")), f.signal);
        if (selection !== "NONE") {
          const count = replies(2).length;
          await send(2, "8");
          await until("invalid row hint", async () => replies(2).length > count, f.signal);
          f.check(!box.attempts().length && f.models.length === start + 1, "out of range hint only");
        }
        await send(2, selection);
        await until("batch settled", async () => f.models.length >= start + 2 && replies(2).at(-1)?.includes("Done") === true, f.signal);
        f.check(box.attempts().map(c => c.input.subject), selection + " effects", ["Review 1","Review 3"]);
      }
    });
  },
});
