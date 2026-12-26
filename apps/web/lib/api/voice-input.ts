import { NoTranscriptGeneratedError, transcribe } from "ai";

import { captureProductEvent } from "../analytics/product-server";
import { isNativeClientEnabled } from "../feature-flags";
import { resolveMeContext } from "./me-context";
import { json } from "./org-context";
import type { Transcript } from "@waka/protocol/api";

/** The first model is cheap and good at mixed Chinese and English. It is in public preview, so an established one stands in. */
export const VOICE_INPUT_MODELS = ["microsoft/mai-transcribe-2.5", "elevenlabs/scribe-v2"];

/** The client records 16 kHz mono 16-bit WAV, stops at two minutes, and stays below Vercel's 4.5 MB for a request body. */
const HEADER_BYTES = 44;
const BYTES_PER_SECOND = 32_000;
const MAX_SECONDS = 125;
const MAX_BYTES = HEADER_BYTES + MAX_SECONDS * BYTES_PER_SECOND;

type Transcribe = (model: string, audio: Uint8Array) => Promise<string>;

const transcribeWith: Transcribe = async (model, audio) => {
  // A model that takes this long is answered for by the next one.
  const { text } = await transcribe({ model, audio, maxRetries: 0, abortSignal: AbortSignal.timeout(25_000) });
  return text.trim();
};

/** Turns a member's recording into words for their composer. Neither the recording nor the words are stored or logged. */
export async function handleVoiceInput(request: Request, run: Transcribe = transcribeWith): Promise<Response> {
  const me = await resolveMeContext(request);
  if (!("userId" in me.body)) return json(me.body, me.status);
  const { userId, orgId } = me.body;
  if (!orgId) return json({ error: "no_team" }, 403);
  if (!await isNativeClientEnabled(orgId)) return json({ error: "not_found" }, 404);
  if (request.headers.get("content-type") !== "audio/wav") return json({ error: "unsupported_type" }, 415);

  const audio = await readRecording(request);
  if (!audio) return json({ error: "too_long" }, 413);
  if (!isRecording(audio)) return json({ error: "invalid_recording" }, 400);

  const started = Date.now();
  const finish = (outcome: "success" | "empty" | "failed", fallback: boolean) => captureProductEvent(
    "waka_voice_input_finished", { userId, orgId },
    { outcome, fallback, audio_ms: Math.round((audio.length - HEADER_BYTES) / BYTES_PER_SECOND * 1000), duration_ms: Date.now() - started },
  );
  for (const [index, model] of VOICE_INPUT_MODELS.entries()) {
    try {
      const text = await run(model, audio);
      finish(text ? "success" : "empty", index > 0);
      return json({ text } satisfies Transcript);
    } catch (error) {
      // The model listened and heard no words. Another one would only charge for the same silence.
      if (NoTranscriptGeneratedError.isInstance(error)) {
        finish("empty", index > 0);
        return json({ text: "" } satisfies Transcript);
      }
      console.error("voice input failed", { model, error: error instanceof Error ? error.name : "unknown" });
    }
  }
  finish("failed", true);
  return json({ error: "transcription_failed" }, 502);
}

/** Null when the body is longer than any recording the client makes. */
async function readRecording(request: Request): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.length;
    if (size > MAX_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function isRecording(audio: Uint8Array): boolean {
  if (audio.length <= HEADER_BYTES) return false;
  const header = Buffer.from(audio.buffer, audio.byteOffset, HEADER_BYTES);
  return header.toString("latin1", 0, 4) === "RIFF" && header.toString("latin1", 8, 16) === "WAVEfmt "
    && header.readUInt16LE(20) === 1 && header.readUInt16LE(22) === 1 && header.readUInt32LE(24) === 16_000 && header.readUInt16LE(34) === 16;
}
