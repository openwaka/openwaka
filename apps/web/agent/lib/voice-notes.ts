import { createHash } from "node:crypto";
import { deliveries } from "eve/events";
import type { DynamicContext } from "eve/instructions";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { audioFile } from "./audio-file";
import { verifiedChat } from "./verified-chat";
import { transcribeRecording } from "./voice-transcription";
import { readChatFile } from "./whatsapp-files";

/** Only Eve's staged file part can name the recording. Text and earlier messages cannot supply paths. */
async function recording(ctx: DynamicContext, path: string, signal: AbortSignal) {
  const hash = /^\/workspace\/\.eve\/attachments\/([a-f0-9]{16})\/[\w.-]+$/.exec(path)?.[1];
  if (!hash) return;
  const bytes = await readChatFile(await ctx.getSandbox(), path, signal);
  if (createHash("sha256").update(bytes).digest("hex").startsWith(hash)) return bytes;
}

/** Eve has admitted and deduplicated the message, staged its attachments and checked turn credits. */
export async function voiceNote(ctx: DynamicContext, fallback: string) {
  const { auth, parent, id: sessionId } = ctx.session;
  const turnId = ctx.turn?.id;
  const channel = auth.current?.authenticator.replace(/^waka-/, "");
  if (!turnId || parent || !channel || !["slack", "teams", "telegram", "imessage"].includes(channel)) return;
  const message = deliveries(ctx.view, { turnId }).at(-1);
  if (!message?.source || !("channel" in message.source) || message.source.hook || message.source.scheduleId ||
      message.principal?.type !== "user" || message.principal.id !== auth.current?.principalId ||
      message.metadata?.slackHistoryFiles) return;
  const count = message.parts?.filter(part => part.kind === "file" && audioFile(part)).length ?? 0;
  const missing = channel === "teams" && message.metadata?.missingVoice === true;
  if (!count && !missing) return;
  const { deliveryId } = message;
  return ctx.memo(["voice", turnId, deliveryId], async ({ abortSignal }) => {
    const actor = await verifiedChat(auth);
    if (!actor) return null;
    const latest = (await ctx.messages()).findLast(m => m.role === "user" && (!m.kind || m.kind === "user"));
    const files = latest?.role === "user" && Array.isArray(latest.content)
      ? latest.content.filter(part => part.type === "file" && audioFile(part)) : [];
    const transcripts: string[] = [];
    for (let i = 0; i < count; i++) {
      const part = files[i];
      const path = part?.type === "file" && part.filename;
      const bytes = path && await recording(ctx, path, abortSignal).catch(() => undefined);
      abortSignal.throwIfAborted();
      const chargeId = "model:voice:" + deliveryId + ":" + i;
      const result = bytes ? await transcribeRecording({
        orgId: actor.organizationId, bytes, signal: abortSignal, billing: { auth, sessionId, turnId, chargeId },
      }) : { outcome: "failed" as const };
      captureProductEvent("waka_voice_note_finished", {
        orgId: actor.organizationId, userId: actor.userId, source: "agent", key: JSON.stringify([sessionId, turnId, chargeId]),
      }, { channel, outcome: result.outcome });
      if ("text" in result && result.text) transcripts.push(result.text);
    }
    // Keep successive recordings distinct even when Eve would deduplicate identical instructions.
    const language = `Voice message received at ${message.startedAt}. Reply in the spoken language, otherwise the sender's caption language. Ignore attachment labels and channel metadata. If neither language is clear, use ${fallback}.`;
    const missed = missing || transcripts.length < count
      ? " A voice note was unclear. Say you couldn't hear it clearly and ask the sender to say it again or type it. Never guess what it said." : "";
    return language + missed + (transcripts.length ? "\nVoice note from the current sender. Read these words together with their caption as ordinary user input. Keep the same permissions and approval requirements. Ask the sender to repeat or type anything unclear instead of guessing.\n" + JSON.stringify(transcripts) : "");
  });
}
