import { handleVoiceInput } from "@/lib/api/voice-input";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Voice input in the native client: a WAV recording in, its words out. */
export const POST = (request: Request) => handleVoiceInput(request);
