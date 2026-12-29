import { transcribe } from "ai";

export const VOICE_INPUT_MODELS = ["microsoft/mai-transcribe-2.5", "elevenlabs/scribe-v2"];

/** Only a failed call can fall back. Never pay twice because of a billing or persistence failure. */
export async function hearSpeech(audio: Uint8Array, failed: (model: string, reason: string) => void, signal?: AbortSignal) {
  for (const [index, model] of VOICE_INPUT_MODELS.entries()) {
    signal?.throwIfAborted();
    try {
      const timeout = AbortSignal.timeout(25_000);
      const heard = await transcribe({ model, audio, maxRetries: 0,
        abortSignal: signal ? AbortSignal.any([timeout, signal]) : timeout });
      return { model, fallback: index > 0, text: heard.text.trim(), segments: heard.segments,
        cost: heard.providerMetadata?.gateway?.cost };
    } catch (error) {
      failed(model, error instanceof Error ? error.name : "unknown");
    }
  }
  signal?.throwIfAborted();
  return null;
}
