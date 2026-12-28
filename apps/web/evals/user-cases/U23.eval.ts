import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { bounded, until } from "../slack/observe";
import { contains, id, inSession, protocol, type Case, type Session } from "./fixture";
import { action, mailbox } from "./mail";
import { refused, tool } from "./tools";
import { attachment, whatsapp } from "./whatsapp";

// Hold a signed admission at the Eve send boundary. Forward its auth and
// serialized thread to the actual tool or compiled channel event handler.
async function interactive(f: Case, effect: "tool" | "reply" | "fallback" | "failure", revoke: boolean) {
  const { channel } = await import("../../agent/channels/whatsapp");
  const { integrationTools } = await import("../../agent/tools/integrations");
  const route = channel.routes.find(r => r.method === "POST");
  if (!route || route.transport === "websocket") throw new Error("Missing WhatsApp route");
  const wa = await whatsapp(f), gate = f.gate(), secret = id(), wire = f.setup.userCases.whatsapp;
  const label = (revoke ? "revoked " : "linked ") + effect;
  const body = f.setup.userCases.graph.body(wa.sender, f.key);
  const request = new Request(f.setup.slack.origin + "/eve/v1/whatsapp", { method: "POST", body, headers: f.setup.userCases.graph.headers(body) });
  const work: Promise<unknown>[] = [];
  let attempts = 0;
  if (effect === "fallback") wire.failures.set(wa.sender, async () => {
    if (++attempts === 2) await gate.hold(f.signal);
    return attempts <= 2;
  });
  async function send(_: unknown, { auth, state }: { auth: Session["auth"]["current"]; state: object }) {
    if (auth.attributes.memberId !== wa.actor.memberId || !contains(state, wa.threadId)) throw new Error("Wrong WhatsApp admission");
    const session = { id: id(), auth: { current: auth, initiator: auth } };
    if (effect === "tool") {
      const box = await mailbox(f, wa.actor, "Inbox");
      const read = tool(f, session, integrationTools()![action], { actionId: "gmail.fetch_emails",
        account: box.account, scope: "personal", input: { query: "review" } });
      await gate.hold(f.signal);
      f.check(await refused(() => read.execute(), /linked|current workspace member/), label + " refused", revoke);
      f.check(box.attempts().length, label + " provider calls", revoke ? 0 : 1);
      return;
    }
    if (effect !== "fallback") await gate.hold(f.signal);
    const event = effect === "failure" ? { type: "turn.settled", data: { turnId: id(), outcome: "failed" } }
      : { type: "content.completed", data: { kind: "text", phase: "reply", value: secret } };
    await inSession(session, view => Reflect.get(channel, "adapter")[event.type](event, { session, state, view }));
  }
  try {
    const response = await route.handler(request, { from: () => ({ send: (...args: Parameters<typeof send>) => {
      // Chat SDK logs handler exceptions. Observe the original promise as well.
      const pending = send(...args);
      work.push(pending);
      return pending;
    } }), waitUntil: (p: Promise<unknown>) => work.push(p) } as never);
    if (!response.ok) throw new Error("WhatsApp intake failed");
    await bounded(gate.entered, label, f.signal);
    if (revoke) await wa.unlink();
    gate.release();
    await bounded(Promise.all(work), label + " completion", f.signal);
  } finally {
    gate.release();
    wire.failures.delete(wa.sender);
  }
  if (effect === "tool") return;
  const posts = wa.replies();
  if (effect === "fallback") f.check(posts.slice(0, 2), label + " two rejected attempts while linked", [secret, secret]);
  const delivered = posts.slice(effect === "fallback" ? 2 : 0);
  f.check(delivered.length, label + " outgoing messages", revoke ? 0 : 1);
  if (!revoke && effect === "reply") f.check(delivered[0] === secret, "linked reply body");
}

async function closedWindow(f: Case, expired: boolean) {
  const { scheduledTriggerParts, WHATSAPP_AWAITING_REPLY } = await import("@waka/db");
  const { configuredWhatsapp, deliverWhatsapp } = await import("../../agent/channels/whatsapp");
  const { whatsappAuth } = await import("../../agent/lib/whatsapp-auth");
  const { recordScheduledReply } = await import("../../agent/lib/scheduled-delivery");
  const active = await configuredWhatsapp();
  if (!active?.scheduledDelivery.templateName) throw new Error("Missing scheduled template");
  const wa = await whatsapp(f), { orgId, memberId, userId } = wa.actor;
  const chat = id(), turn = id(), segment = id(), title = "Inventory report", result = id();
  const label = expired ? "expired" : "recent";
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
  await recordScheduledReply(auth, wa.threadId, result, (text, check) => deliverWhatsapp(wa.threadId, text, check), active.scheduledDelivery);
  const sent = await state(), messageId = sent.parts[0]?.toolCallId;
  if (sent.status !== "done" || !messageId || !wa.replies().includes(result)) throw new Error("Missing tracked WhatsApp send");
  const status = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: id(), changes: [{ field: "messages", value: {
    messaging_product: "whatsapp", metadata: { phone_number_id: active.phoneNumberId },
    statuses: [{ id: messageId, recipient_id: wa.sender, status: "failed", errors: [{ code: 131047 }] }],
  } }] }] });
  f.check(await wa.post(status), label + " signed window status", 200);
  const pending = await state();
  f.check(pending.status === "failed" && pending.error === WHATSAPP_AWAITING_REPLY && contains(pending.parts, result),
    label + " saved result awaits reply");
  const templates = f.setup.userCases.whatsapp.requests.map(r => r.json).filter(p => p?.type === "template" &&
    (p.to ?? p.recipient) === wa.sender);
  f.check(templates.length === 1 && templates[0].template.name === active.scheduledDelivery.templateName &&
    !contains(templates, result), label + " single private template");
  f.check(templates[0]?.template.components, label + " title only", [{ type: "body", parameters: [{ type: "text", text: title }] }]);
  if (expired) await f.sql(`UPDATE message SET "createdAt"=now()-interval '8 days' WHERE id=$1`, segment);
  const start = wa.replies().length;
  // A link-code reply takes the verified inbound flush path without starting
  // another model turn. Race two distinct signed messages against the claim.
  const inbound = "WAKA-1234-5678", other = await whatsapp(f);
  await other.send(inbound);
  f.check(!contains(other.replies(), result) && wa.replies().length === start && (await state()).error === WHATSAPP_AWAITING_REPLY,
    label + " wrong sender cannot flush");
  f.check(await Promise.all([wa.send(inbound), wa.send(inbound)]), label + " concurrent inbound", [200, 200]);
  const final = await state(), flushed = wa.replies().slice(start).filter(text => text.includes(result));
  f.check(flushed.length, label + " result sends", expired ? 0 : 1);
  f.check(expired ? final.error === "whatsapp_window_closed" && final.status === "failed" && !final.parts.length :
    final.status === "done" && final.error === null && contains(final.parts, result) && flushed[0]?.includes(title), label + " final outcome");
}

export default defineEval<typeof config>({
  description: "WhatsApp intake, interactive unlink and one-time retrieval after the messaging window closes.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const unlinked = await whatsapp(f), denied = await whatsapp(f, "US"), linked = await whatsapp(f);
      await unlinked.unlink();
      f.check(await Promise.all([unlinked.send(f.key), denied.send(f.key)]), "signed intake", [200, 200]);
      f.check(contains(unlinked.replies(), "/login") && contains(denied.replies(), "unavailable"), "unlinked and market notices");
      f.check(f.models.length, "no ineligible inference", 0);
      const control = id();
      f.script = () => control;
      await linked.send(f.key);
      await until("linked WhatsApp control", () => linked.replies().includes(control), f.signal);
      f.check(f.models.length, "linked model turn", 1);
      for (const effect of ["tool", "reply", "failure", "fallback"] as const) {
        await interactive(f, effect, false);
        await interactive(f, effect, true);
      }
      await attachment(f, "linked");
      await attachment(f, "during read");
      await closedWindow(f, false);
      await closedWindow(f, true);
    });
  },
});
