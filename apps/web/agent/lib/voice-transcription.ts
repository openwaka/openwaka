import { billingEnabled, readAvailableCredits } from "@waka/db";
import { transcribe } from "ai";

import { record, type MemberAuth } from "./tool-support";
import { costMicros, recordTurnCharge } from "./turn-credits";

const DEFAULT_TRANSCRIBE_MODEL = "openai/gpt-4o-mini-transcribe";

export type VoiceTranscription = {
  text: string;
  costMicrosUsd?: number;
  modelId?: string;
};

async function transcribeVoice(audio: Uint8Array, modelId: string, signal?: AbortSignal): Promise<VoiceTranscription> {
  const result = await transcribe({
    model: modelId,
    audio,
    maxRetries: 1,
    abortSignal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
  });
  const cost = record(result.providerMetadata?.gateway)?.cost;
  return {
    text: result.text.trim(),
    costMicrosUsd: cost == null ? undefined : costMicros(Number(cost), 1_000_000),
    modelId,
  };
}

/** An empty transcript still costs what the gateway billed, even if the caller cancelled while waiting. */
export async function transcribeRecording(input: {
  bytes: Uint8Array;
  orgId: string;
  signal?: AbortSignal;
  billing?: { auth: MemberAuth; sessionId: string; turnId: string; chargeId: string };
  transcribe?: (audio: Uint8Array, signal?: AbortSignal) => Promise<string | VoiceTranscription>;
}) {
  const { orgId, bytes, signal, billing } = input;
  const model = process.env.WAKA_TRANSCRIBE_MODEL?.trim() || DEFAULT_TRANSCRIBE_MODEL;
  const metered = billingEnabled();
  if (metered && (await readAvailableCredits(orgId)).available <= BigInt(0)) {
    return { outcome: "no_credits" as const };
  }
  const reconcile = (reason: string) => {
    if (metered) console.error(JSON.stringify({ event: "waka.billing.voice_unreconciled", orgId, model, reason }));
  };
  let transcription: VoiceTranscription;
  signal?.throwIfAborted();
  try {
    const result = input.transcribe ? await input.transcribe(bytes, signal) : await transcribeVoice(bytes, model, signal);
    transcription = typeof result === "string" ? { text: result } : result;
  } catch {
    reconcile("failed");
    signal?.throwIfAborted();
    return { outcome: "failed" as const };
  }
  const { costMicrosUsd, modelId } = transcription;
  if (costMicrosUsd == null) reconcile("no_cost");
  else if (metered && costMicrosUsd > 0 && billing) {
    await recordTurnCharge({
      ...billing, costMicrosUsd,
      ...(modelId && { model: { id: modelId, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 } }),
    });
  }
  signal?.throwIfAborted();
  const text = transcription.text.trim();
  return { text, outcome: text ? "success" as const : "empty" as const };
}
