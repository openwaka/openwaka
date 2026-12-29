import { billingEnabled, readAvailableCredits } from "@waka/db";
import type { UserContent } from "ai";
import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { saveLesson } from "../../lib/api/lesson-draft";
import { hearSpeech } from "../../lib/api/transcription";
import { consoleUrl } from "../../lib/org-link";
import { automatedTurn, requireTeamAudience } from "../lib/chat-audience";
import { generateRecordingDraft } from "../lib/recording-draft";
import { hasRecording, resolveRecording, timedSpeech, withRecording } from "../lib/recording-media";
import { isExternalSlackSender, requireMember } from "../lib/tool-support";
import { costMicros, recordTurnCharge } from "../lib/turn-credits";

export default defineDynamic(context => {
  const parts = context.turn?.input ?? [];
  const principal = context.session.auth.current;
  const paths = principal?.authenticator === "waka-web" && principal.attributes.webRecordings;
  const mounted = typeof paths === "string" ? paths.split("\n") : [];
  if (!principal || principal.attributes.eventRunId || context.session.parent || context.session.schedule ||
      automatedTurn(context.session.auth) || isExternalSlackSender(context.session.auth) ||
      !["waka-web", "waka-slack"].includes(principal.authenticator) ||
      !hasRecording(parts, mounted)) return null;

  return defineTool({
    description: "When explicitly asked to learn a skill from an attached screen recording in Web or Slack, use this to create a private editable draft. Return the owner link only. Never post steps to a channel. Never use on ordinary video questions.",
    inputSchema: z.object({
      path: z.string().max(1024).describe("The exact attachment path or inbox path of the recording attached to this message."),
      guidance: z.string().max(1500).describe("Only the sender's explicit instructions about this lesson, including their language."),
    }),
    async execute({ path: input, guidance }, ctx) {
      const { auth, id: sessionId, turn } = ctx.session;
      const turnId = turn?.id;
      if (!sessionId || !turnId || !ctx.callId || !auth.current ||
        !["waka-web", "waka-slack"].includes(auth.current.authenticator) || automatedTurn(auth) || isExternalSlackSender(auth)) {
        throw new Error("Teach from your own Web or internal Slack chat.");
      }
      const verify = async () => {
        const member = await requireMember(auth);
        if (!member.userId || !member.memberId || await requireTeamAudience(auth) === "external") {
          throw new Error("Teach from your own Web or internal Slack chat.");
        }
        return { organizationId: member.orgId, userId: member.userId };
      };
      const actor = await verify();
      const signal = ctx.abortSignal;
      const check = async () => {
        signal.throwIfAborted();
        if (billingEnabled() && (await readAvailableCredits(actor.organizationId)).available <= BigInt(0)) throw new Error("The team is out of credits.");
      };
      const charge = async (part: string, id: string, cost: unknown, inputTokens = 0, outputTokens = 0, cachedInputTokens = 0) => {
        if (!billingEnabled()) return;
        const chargeId = "model:lesson:" + ctx.callId + ":" + part;
        if (cost == null || !Number.isFinite(Number(cost)) || Number(cost) < 0) {
          console.error("Recording cost unavailable", { sessionId, turnId, chargeId, model: id });
          return;
        }
        await recordTurnCharge({ auth, sessionId, turnId, chargeId, costMicrosUsd: costMicros(Number(cost), 1_000_000),
          model: { id, inputTokens, outputTokens, cachedInputTokens } });
      };
      await check();
      const path = await resolveRecording(ctx, input, parts, mounted);
      return withRecording(await ctx.getSandbox(), path, signal, async ({ frames, parts, audio }) => {
        const notes: string[] = [];
        let incomplete = false;
        for (let i = 0; i < parts; i++) {
          await check();
          const result = await hearSpeech(await audio(i), (id, reason) =>
            console.warn("Recording transcription failed", { sessionId, turnId, part: i, model: id, reason }), signal);
          if (!result) incomplete = true;
          else await charge(String(i), result.model, result.cost);
          notes.push(...timedSpeech(i, result));
        }
        await verify();
        await check();
        const content: UserContent = [{ type: "text", text: JSON.stringify({ guidance, narration: notes.length ? notes : "No speech" }) }];
        frames.forEach((image, index) => {
          content.push({ type: "text", text: index * 5 + "s" }, { type: "image", image, mediaType: "image/jpeg" });
        });
        const text = await generateRecordingDraft(content, signal, charge);
        const current = await verify();
        if (actor.userId !== current.userId || actor.organizationId !== current.organizationId) throw new Error("The recording owner changed.");
        const id = await saveLesson(workspaceBlobStore(process.env, actor.organizationId).objects(), actor, text);
        return { privateDraft: consoleUrl("/skills/lessons/" + id, actor.organizationId), incompleteNarration: incomplete,
          next: "Give only this private review link, mention any missing narration. Do not publish or send files." };
      });
    },
  });
});
