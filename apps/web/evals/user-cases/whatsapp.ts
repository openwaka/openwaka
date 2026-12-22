import { bounded } from "../slack/observe";
import { id, type Case } from "./fixture";
import { blobs } from "./storage";
import { refused, tool } from "./tools";

export async function whatsapp(f: Case, market = "DE") {
  const { whatsappThreadId, whatsappMemberOf } = await import("@waka/db");
  const { resolveWhatsappInputAuth } = await import("../../agent/lib/whatsapp-auth");
  const { phone, graph, whatsapp: wire } = f.setup.userCases;
  const actor = await f.member(), sender = market + "." + id().replaceAll("-", "");
  const threadId = whatsappThreadId(phone.PHONE_NUMBER_ID, sender);
  await f.sql('INSERT INTO whatsapp_binding("memberId","waUserId","boundAt","teamNumber") VALUES ($1,$2,now(),$3)',
    actor.memberId, sender, phone.DISPLAY_NUMBER);
  const current = await resolveWhatsappInputAuth({ user: { userId: sender } });
  const session = current && { id: id(), auth: { current, initiator: current } };
  const post = (raw: string) => f.webhook("whatsapp", raw, graph.headers(raw));
  const send = (text: string) => post(graph.body(sender, text));
  const replies = () => wire.replies().filter(r => r.to === sender).map(r => r.text as string);
  async function unlink() {
    await f.sql('DELETE FROM whatsapp_binding WHERE "memberId"=$1', actor.memberId);
    if (await whatsappMemberOf(sender) || !(await f.sql("SELECT 1 FROM member WHERE id=$1", actor.memberId)).length)
      throw new Error("Expected an unlinked sender with intact membership");
  }
  if (market === "DE" && current?.attributes.memberId !== actor.memberId) throw new Error("Missing linked sender");
  return { actor, sender, threadId, send, replies, post, unlink, get session() {
    if (!session) throw new Error("No eligible WhatsApp session");
    return session;
  } };
}

// Exercise the real tool with a held sandbox stream. Only the read and the
// transcription transport are local substitutes. Inspect the durable store.
export async function attachment(f: Case, phase: "linked" | "during read" | "before entry") {
  const { default: save } = await import("../../agent/tools/save_attachment");
  const wa = await whatsapp(f), gate = f.gate();
  const audio = phase !== "before entry", name = audio ? "voice.wav" : "note.txt";
  const bytes = Buffer.from("RIFF0000WAVE" + id()), path = "/workspace/.eve/attachments/" + id() + "/" + name;
  const op = tool(f, wa.session, save, { path, mediaType: audio ? "audio/wav" : "text/plain" }, id(), {
    channel: { kind: "channel:whatsapp", metadata: { threadId: wa.threadId } },
    getSandbox: async () => ({ async readFile() {
      if (phase === "during read") await gate.hold(f.signal);
      return new Response(bytes).body;
    } }),
  });
  if (phase === "before entry") await wa.unlink();
  const counters = f.setup.userCases.counters, start = counters.transcriptions;
  const result = refused(async () => {
    const receipt = await op.execute();
    if (phase === "linked") f.check(receipt.transcript, "linked transcript", "Local audio");
  }, /no longer linked|not.linked|current workspace member|revoked/i);
  if (phase === "during read") {
    try {
      await bounded(Promise.race([gate.entered, result.then(() => { throw new Error("Expected audio read"); })]), "audio read", f.signal);
      await wa.unlink();
    } finally { gate.release(); }
  }
  const linked = phase === "linked";
  f.check(await result, phase + " attachment refusal", !linked);
  const objects = (await blobs(f)).objects();
  let saved = 0;
  for await (const item of objects.list(wa.actor.orgId + "/member/" + wa.actor.userId + "/workspace/inbox/")) saved += item.size;
  f.check(saved, phase + " private inbox bytes", linked ? bytes.length : 0);
  if (audio) f.check(counters.transcriptions - start, phase + " transcription requests", linked ? 1 : 0);
}
