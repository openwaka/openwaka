/** A file attached in web chat may be as large as one a chat app delivers (Eve's default upload policy). */
export const CHAT_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;
/** One request stays under Vercel's 4.5 MB request body limit; larger files arrive in several parts. */
export const CHAT_UPLOAD_PART_BYTES = 3.5 * 1024 * 1024;
export const CHAT_UPLOAD_MAX_PARTS = Math.ceil(CHAT_UPLOAD_MAX_BYTES / CHAT_UPLOAD_PART_BYTES);
/** Files one web chat message may carry. */
export const CHAT_UPLOAD_MAX_FILES = 10;

export type ChatUpload = { url: string; filename: string; mediaType: string; size: number };

const BUSY_RETRY_DELAYS_MS = [150, 300, 600, 1200] as const;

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

/**
 * Send a file to the member's upload endpoint in parts no larger than CHAT_UPLOAD_PART_BYTES, in order.
 * The last part's answer is the stored file. Retries a part with bounded backoff ONLY when the server
 * explicitly signals `503 upload_busy` (advisory lock contention before any bytes were written).
 */
export async function uploadChatFile(
  orgId: string,
  file: Blob & { name: string },
  options: { signal?: AbortSignal; fetch?: typeof fetch; id?: string; retryDelaysMs?: readonly number[] } = {},
): Promise<ChatUpload> {
  if (file.size > CHAT_UPLOAD_MAX_BYTES) throw new ChatUploadFailed("too_large");
  const send = options.fetch ?? fetch;
  const id = options.id ?? crypto.randomUUID();
  const retryDelays = options.retryDelaysMs ?? BUSY_RETRY_DELAYS_MS;
  const parts = Math.max(1, Math.ceil(file.size / CHAT_UPLOAD_PART_BYTES));
  for (let part = 0; part < parts; part++) {
    const query = new URLSearchParams({ upload: id, part: String(part), parts: String(parts), name: file.name, type: file.type });
    const slice = file.slice(part * CHAT_UPLOAD_PART_BYTES, (part + 1) * CHAT_UPLOAD_PART_BYTES);
    let response: Response | undefined;
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      response = await send(`/api/orgs/${encodeURIComponent(orgId)}/uploads?${query}`, {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: slice,
        signal: options.signal,
      });
      if (response.ok) break;
      if (response.status === 503 && attempt < retryDelays.length) {
        const payload = await response.json().catch(() => null) as { error?: unknown } | null;
        if (payload?.error === "upload_busy") {
          await waitWithSignal(retryDelays[attempt]!, options.signal);
          continue;
        }
      }
      throw new ChatUploadFailed(response.status === 413 ? "too_large" : response.status === 507 ? "quota" : response.status === 409 ? "conflict" : "failed");
    }
    if (!response?.ok) throw new ChatUploadFailed("failed");
    if (part === parts - 1) return await response.json() as ChatUpload;
  }
  throw new ChatUploadFailed("failed");
}

export class ChatUploadFailed extends Error {
  constructor(readonly reason: "too_large" | "quota" | "conflict" | "failed") {
    super(reason);
  }
}
