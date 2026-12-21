import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { whatsapp } from "../user-cases/whatsapp";
import { contains, id } from "../user-cases/fixture";

export default defineEval<typeof config>({
  description: "Only a missing localized notice permits English fallback for a closed messaging window.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { scheduledTriggerParts, WHATSAPP_AWAITING_REPLY } = await import("@waka/db");
      const { configuredWhatsapp, deliverWhatsapp } = await import("../../agent/channels/whatsapp");
      const { whatsappAuth } = await import("../../agent/lib/whatsapp-auth");
      const { recordScheduledReply } = await import("../../agent/lib/scheduled-delivery");
      const active = await configuredWhatsapp();
      if (!active?.scheduledDelivery.templateName) throw new Error("Missing scheduled template");

      for (const label of ["immediate", "status", "other"]) {
        await fallback(label);
      }
      const restricted = await whatsapp(f, "US");
      const start = f.models.length;
      await restricted.send(f.key);
      f.check(f.models.length === start && contains(restricted.replies(), "unavailable"), "restricted sender not admitted");
      async function fallback(label: string) {
        const wa = await whatsapp(f), { orgId, memberId, userId } = wa.actor;
        const chat = id(), turn = id(), segment = id(), title = "Inventory report", result = id();
        await f.sql('UPDATE "user" SET locale=\'de\' WHERE id=$1', userId);
        const wire = f.setup.userCases.whatsapp;
        wire.failures.set(wa.sender, (payload: { type: string }) => payload.type === "template"
          ? templates().length === 1 && (label === "other" ? 131026 : 132001)
          : label === "immediate" && 131047);
        const templates = () => wire.requests.map(r => r.json).filter(p => p?.type === "template" && (p.to ?? p.recipient) === wa.sender);
        const parts = scheduledTriggerParts({ reminderId: id(), title, instruction: "Check inventory.", timeZone: "UTC",
          scheduledAt: new Date(), executionMode: "turn" });
        await f.sql(`INSERT INTO chat(id,"organizationId",platform,"channelId","chatType","threadRootId")
          VALUES ($1,$2,'whatsapp',$3,'p2p',$4)`, chat, orgId, wa.threadId, memberId);
        await f.sql(`INSERT INTO message(id,"organizationId","chatId","turnId",role,"createdByUserId",parts,status)
          VALUES ($1,$2,$3,$1,'user',$4,$5,NULL),($6,$2,$3,$1,'assistant',NULL,'[]','unknown')`,
          turn, orgId, chat, userId, JSON.stringify(parts), segment);
        const state = async () => (await f.sql<{ status: string; error: string | null; parts: { toolCallId: string }[] }>(
          "SELECT status,error,parts FROM message WHERE id=$1", segment))[0];
        const auth = whatsappAuth(wa.actor, { waUserId: wa.sender, scheduledSegmentId: segment });
        await recordScheduledReply(auth, wa.threadId, result, (text, check) => deliverWhatsapp(wa.threadId, text, check), active!.scheduledDelivery);
        const sent = await state(), messageId = sent.parts[0]?.toolCallId;

        wire.failures.delete(wa.sender);
        if (label !== "immediate") {
          f.check(sent.status === "done" && !!messageId, label + " accepted before failure");
          wire.failures.set(wa.sender, (payload: { type: string }) => payload.type === "template" &&
            templates().length === 1 && (label === "other" ? 131026 : 132001));
          const status = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: id(), changes: [{ field: "messages", value: {
            messaging_product: "whatsapp", metadata: { phone_number_id: active!.phoneNumberId },
            statuses: [{ id: messageId, recipient_id: wa.sender, status: "failed", errors: [{ code: 131047 }] }],
          } }] }] });
          f.check(await wa.post(status), label + " signed failure", 200);
          await wa.post(status);
          wire.failures.delete(wa.sender);
        }
        f.check(templates().map(p => p.template.language.code), label + " exact template languages", label === "other" ? ["de"] : ["de", "en"]);
        f.check(!contains(templates(), result) && contains(templates(), title), label + " title only");
        if (label === "other") return;
        f.check((await state()).error === WHATSAPP_AWAITING_REPLY, label + " awaits reply");
        const start = wa.replies().length;
        await Promise.all([wa.send("WAKA-1234-5678"), wa.send("WAKA-1234-5678")]);
        const delivered = wa.replies().slice(start).filter(text => text.includes(result));
        f.check(delivered.length === 1 && (await state()).status === "done", label + " exactly one claim");
      }
    });
  },
});
