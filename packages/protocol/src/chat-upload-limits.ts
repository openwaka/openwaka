/** One file attached in web chat. */
export const CHAT_UPLOAD_MAX_BYTES = 100 * 1024 * 1024;
/** All files of one Teams message together, and one file Setall offers on a Teams file card. */
export const TEAMS_FILES_MAX_BYTES = 25 * 1024 * 1024;
/** One request stays under Vercel's 4.5 MB request body limit; larger files arrive in several parts. */
export const CHAT_UPLOAD_PART_BYTES = 3.5 * 1024 * 1024;
export const CHAT_UPLOAD_MAX_PARTS = Math.ceil(CHAT_UPLOAD_MAX_BYTES / CHAT_UPLOAD_PART_BYTES);
/** Files one web chat message may carry. */
export const CHAT_UPLOAD_MAX_FILES = 10;

export type ChatUpload = { url: string; filename: string; mediaType: string; size: number };

const PART_RETRY_DELAYS_MS = [150, 300, 600, 1200, 2400] as const;

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    signal?.throwIfAborted();
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Send one part, again after a lost connection or a server error (507 means the storage is full, so not then). */
async function sendPart(send: () => Promise<Response>, retryDelays: readonly number[], signal?: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    const last = attempt >= retryDelays.length;
    try {
      const response = await send();
      if (last || response.status < 500 || response.status === 507) return { response, repeated: attempt > 0 };
    } catch (error) {
      if (last || signal?.aborted) throw error;
    }
    await waitWithSignal(retryDelays[attempt]!, signal);
  }
}

/**
 * Send a file to the member's upload endpoint in parts no larger than CHAT_UPLOAD_PART_BYTES, in order.
 * The last part's answer is the stored file. Repeating a part is safe: an earlier part replaces itself, and the last
 * one stores the file under its own digest. The server uses up the earlier parts when it handles the last one, so when
 * the answer to that was lost, its repeat finds them missing. All parts are then sent once more.
 */
export async function uploadChatFile(
  orgId: string,
  file: Blob & { name: string },
  options: { signal?: AbortSignal; fetch?: typeof fetch; id?: string; retryDelaysMs?: readonly number[] } = {},
): Promise<ChatUpload> {
  if (file.size > CHAT_UPLOAD_MAX_BYTES) throw new ChatUploadFailed("too_large");
  const send = options.fetch ?? fetch;
  const id = options.id ?? crypto.randomUUID();
  const parts = Math.max(1, Math.ceil(file.size / CHAT_UPLOAD_PART_BYTES));
  let restarted = false;
  for (let part = 0; part < parts; part++) {
    const query = new URLSearchParams({ upload: id, part: String(part), parts: String(parts), name: file.name, type: file.type });
    const slice = file.slice(part * CHAT_UPLOAD_PART_BYTES, (part + 1) * CHAT_UPLOAD_PART_BYTES);
    const { response, repeated } = await sendPart(() => send(`/api/orgs/${encodeURIComponent(orgId)}/uploads?${query}`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: slice,
      signal: options.signal,
    }), options.retryDelaysMs ?? PART_RETRY_DELAYS_MS, options.signal);
    if (response.ok) {
      if (part === parts - 1) return await response.json() as ChatUpload;
      continue;
    }
    if (repeated && !restarted && response.status === 400) {
      const payload = await response.json().catch(() => null) as { error?: unknown } | null;
      if (payload?.error === "missing_parts") {
        restarted = true;
        part = -1;
        continue;
      }
    }
    throw new ChatUploadFailed(response.status === 413 ? "too_large" : response.status === 507 ? "quota" : response.status === 409 ? "conflict" : "failed");
  }
  throw new ChatUploadFailed("failed");
}

export class ChatUploadFailed extends Error {
  constructor(readonly reason: "too_large" | "quota" | "conflict" | "failed") {
    super(reason);
  }
}
