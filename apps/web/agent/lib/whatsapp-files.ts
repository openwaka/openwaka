import { createHash } from "node:crypto";
import { posix } from "node:path";
import { billingEnabled, ObjectFileSystem, readAvailableCredits, sniffContentType, type BlobStore } from "@waka/db";
import { transcribe } from "ai";
import type { SandboxSession } from "eve/sandbox";

import { reminderChatOf, type SessionIdentity } from "./identity";
import { record, type MemberAuth } from "./tool-support";
import { costMicros, recordTurnCharge } from "./turn-credits";
import { SCRATCH_WORKSPACE, shellQuote } from "./workspace";

const DEFAULT_TRANSCRIBE_MODEL = "openai/gpt-4o-mini-transcribe";

export const CHAT_FILE_LIMIT = 25 * 1024 * 1024;
export const SLACK_FILE_LIMIT = 100 * 1024 * 1024;

export function chatFileSize(bytes: number) {
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${bytes} bytes`;
  return Number.isInteger(mb) ? `${mb} MB` : `about ${mb.toFixed(2)} MB (${bytes} bytes)`;
}

function fileRecovery(directory: string) {
  return `Save an authorized deliverable under outputs/ relative to the active workspace (${directory}) and send that path. Keep paths private.`;
}

/** `team`: see `workspacePath`. */
export function sandboxFilePath(path: string, directory = "/workspace", team = false): string {
  const absolute = posix.resolve(directory, path);
  const roots = directory === SCRATCH_WORKSPACE ? [`${SCRATCH_WORKSPACE}/`, ...(team ? ["/workspace/", "/team/"] : [])]
    : directory === "/workspace" ? ["/workspace/", `${SCRATCH_WORKSPACE}/`]
    : directory === "/team/workspace" ? ["/workspace/", "/team/"] : ["/workspace/", "/team/", "/member/", "/linked-member/", `${SCRATCH_WORKSPACE}/`];
  if (path.includes("\0") || !roots.some((root) => absolute.startsWith(root))) {
    throw new Error("Choose a file within the session workspace. " + fileRecovery(directory));
  }
  return absolute;
}

export async function resolveChatFile(sandbox: Pick<SandboxSession, "run">, path: string, directory: string, signal?: AbortSignal, team = false) {
  const file = sandboxFilePath(path, directory, team);
  const result = await sandbox.run({
    command: "test -f " + shellQuote(file) + " && realpath -e -- " + shellQuote(file), signal,
  });
  if (result.exitCode !== 0) throw new Error("Choose an existing file within the session workspace. " + fileRecovery(directory));
  return sandboxFilePath(result.stdout.replace(/\n$/, ""), directory, team);
}

export function requireWhatsappFileThread(current: Parameters<typeof reminderChatOf>[0], thread: unknown): string {
  if (current?.attributes.scheduledOccurrenceId || typeof thread !== "string" || thread !== reminderChatOf(current)?.channelId) {
    throw new Error("There is no active WhatsApp chat to send this file to.");
  }
  return thread;
}

export type VoiceTranscription = {
  text: string;
  costMicrosUsd?: number;
  modelId?: string;
};

async function transcribeVoice(audio: Uint8Array, signal?: AbortSignal): Promise<VoiceTranscription> {
  const modelId = process.env.WAKA_TRANSCRIBE_MODEL?.trim() || DEFAULT_TRANSCRIBE_MODEL;
  const result = await transcribe({
    model: modelId,
    audio,
    maxRetries: 1,
    abortSignal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
  });
  return {
    text: result.text.trim(),
    costMicrosUsd: costMicros(Number(record(result.providerMetadata?.gateway)?.cost ?? 0), 1_000_000),
    modelId,
  };
}

async function readChatFile(sandbox: Pick<SandboxSession, "readFile">, path: string, signal?: AbortSignal, maxBytes = CHAT_FILE_LIMIT) {
  const stream = await sandbox.readFile({ path, signal });
  if (!stream) throw new Error("The file could not be found.");
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > maxBytes) throw new Error(`The file exceeds the ${chatFileSize(maxBytes)} limit.`);
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const data = Buffer.concat(chunks, byteLength);
  if (!data.byteLength) throw new Error("The file is empty.");
  return data;
}

const openXmlMimeTypes = new Map([
  [".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  [".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
]);
const legacyOfficeMimeTypes = new Map([
  [".xls", "application/vnd.ms-excel"],
  [".doc", "application/msword"],
  [".ppt", "application/vnd.ms-powerpoint"],
]);

export async function workspaceUpload(sandbox: Pick<SandboxSession, "readFile">, path: string, signal?: AbortSignal, maxBytes = CHAT_FILE_LIMIT) {
  const data = await readChatFile(sandbox, path, signal, maxBytes);
  const mime = sniffContentType(data);
  const extension = posix.extname(path).toLowerCase();
  let mimeType: string | undefined = mime;
  if (mime === "application/zip") mimeType = openXmlMimeTypes.get(extension) ?? mime;
  // Leave unrecognized binary formats to the channel adapter's media detection.
  if (mime === "application/octet-stream") mimeType = legacyOfficeMimeTypes.get(extension);
  return { filename: posix.basename(path), data, mimeType };
}

export async function saveWhatsappAttachment(input: {
  sandbox: Pick<SandboxSession, "readFile">;
  path: string;
  mediaType: string;
  identity: SessionIdentity;
  authorize: () => Promise<unknown>;
  blobs: BlobStore;
  signal?: AbortSignal;
  billing?: { auth: MemberAuth; sessionId: string; turnId: string; callId: string };
  transcribe?: (audio: Uint8Array, signal?: AbortSignal) => Promise<string | VoiceTranscription>;
}) {
  const { orgId, userId, memberId } = input.identity;
  if (!userId || !memberId) throw new Error("Saving an attachment requires a personal workspace.");
  const path = sandboxFilePath(input.path);
  if (!/^\/workspace\/\.eve\/attachments\/[^/]+\/[^/]+$/.test(path)) {
    throw new Error("Choose an attachment from the path supplied by the chat.");
  }

  const bytes = await readChatFile(input.sandbox, path, input.signal);
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 24);
  const filename = posix.basename(path).normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, "_").slice(0, 120);
  const personalPath = "/workspace/inbox/" + hash + "/" + filename;
  const mediaType = input.mediaType.split(";")[0]?.trim().toLowerCase();
  const fs = new ObjectFileSystem({ blobs: input.blobs, scope: { kind: "user", organizationId: orgId, userId } });
  const authorize = async () => {
    await input.authorize();
    input.signal?.throwIfAborted();
  };
  await authorize();
  await fs.mkdir(posix.dirname(personalPath), { recursive: true });
  await authorize();
  await fs.putBytes(personalPath, bytes, {
    expected: { id: null, sha256: null },
    contentType: mediaType || sniffContentType(bytes),
  });
  const saved = { savedAs: "inbox/" + hash + "/" + filename };
  if (!mediaType?.startsWith("audio/")) return saved;

  await authorize();
  if (billingEnabled()) {
    const { available } = await readAvailableCredits(orgId);
    if (available <= BigInt(0)) return { ...saved, transcriptionUnavailable: true };
  }
  let transcription: VoiceTranscription;
  try {
    const result = await (input.transcribe ?? transcribeVoice)(bytes, input.signal);
    transcription = typeof result === "string" ? { text: result } : result;
  } catch {
    input.signal?.throwIfAborted();
    return { ...saved, transcriptionUnavailable: true };
  }
  const costMicrosUsd = transcription.costMicrosUsd ?? 0;
  if (billingEnabled() && costMicrosUsd > 0 && input.billing) {
    await recordTurnCharge({
      auth: input.billing.auth,
      sessionId: input.billing.sessionId,
      turnId: input.billing.turnId,
      chargeId: "model:whatsapp-transcribe:" + input.billing.callId,
      costMicrosUsd,
      ...(transcription.modelId && {
        model: { id: transcription.modelId, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      }),
    });
  }
  input.signal?.throwIfAborted();
  const transcript = transcription.text.trim();
  if (transcript) return { ...saved, transcript };
  return { ...saved, transcriptionUnavailable: true };
}
