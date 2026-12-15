import { createHash } from "node:crypto";
import type { LarkDomain } from "@waka/db";

/** Official Lark (international) and Feishu (China) OpenAPI base URLs. */
const LARK_OPENAPI_BASE: Record<LarkDomain, string> = {
  lark: "https://open.larksuite.com",
  feishu: "https://open.feishu.cn",
};

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const EXPIRED_TOKEN_CODES = new Set([99991661, 99991663, 99991664]);

export type LarkApiCredentials = {
  domain: LarkDomain;
  appId: string;
  appSecret: string;
  baseUrl?: string;
};

export type LarkRequestOptions = {
  fetch?: typeof fetch;
  signal?: AbortSignal;
};

export class LarkApiError extends Error {
  readonly code?: number;
  readonly httpStatus?: number;
  constructor(message: string, options?: { code?: number; httpStatus?: number }) {
    super(message);
    this.name = "LarkApiError";
    this.code = options?.code;
    this.httpStatus = options?.httpStatus;
  }
}

function larkApiBaseUrl(domain: LarkDomain, env: NodeJS.ProcessEnv = process.env): string {
  const override = !env.VERCEL ? env.WAKA_LARK_API_BASE_URL?.trim() : undefined;
  if (override) return override.replace(/\/+$/, "");
  return LARK_OPENAPI_BASE[domain];
}

type CachedToken = { token: string; expiresAt: number };
const tokenCache = new Map<string, CachedToken>();
const inflightTokens = new Map<string, Promise<string>>();

function tokenCacheKey(baseUrl: string, appId: string, appSecret: string): string {
  const secretHash = createHash("sha256").update(appSecret).digest("hex").slice(0, 16);
  return `${baseUrl}:${appId}:${secretHash}`;
}

export function invalidateLarkTokenCache(appId?: string): void {
  if (!appId) {
    tokenCache.clear();
    inflightTokens.clear();
    return;
  }
  const needle = `:${appId}:`;
  for (const key of tokenCache.keys()) {
    if (key.includes(needle)) tokenCache.delete(key);
  }
  for (const key of inflightTokens.keys()) {
    if (key.includes(needle)) inflightTokens.delete(key);
  }
}

async function getTenantAccessToken(
  creds: LarkApiCredentials,
  options: LarkRequestOptions & { forceRefresh?: boolean } = {},
): Promise<string> {
  const baseUrl = (creds.baseUrl ?? larkApiBaseUrl(creds.domain)).replace(/\/+$/, "");
  const key = tokenCacheKey(baseUrl, creds.appId, creds.appSecret);
  if (!options.forceRefresh) {
    const cached = tokenCache.get(key);
    if (cached && cached.expiresAt > Date.now() + TOKEN_REFRESH_MARGIN_MS) {
      return cached.token;
    }
    const inflight = inflightTokens.get(key);
    if (inflight) return inflight;
  }

  const doFetch = options.fetch ?? fetch;
  const pending = (async () => {
    const response = await doFetch(`${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ app_id: creds.appId, app_secret: creds.appSecret }),
      signal: options.signal,
    });
    const body = await response.json().catch(() => null) as {
      code?: number;
      msg?: string;
      tenant_access_token?: string;
      expire?: number;
    } | null;
    if (!response.ok || body?.code !== 0 || typeof body.tenant_access_token !== "string" || !body.tenant_access_token) {
      throw new LarkApiError(`Lark tenant_access_token request failed (${body?.code ?? response.status})`, {
        code: body?.code,
        httpStatus: response.status,
      });
    }
    const expireSec = typeof body.expire === "number" && body.expire > 0 ? body.expire : 7200;
    tokenCache.set(key, {
      token: body.tenant_access_token,
      expiresAt: Date.now() + expireSec * 1000,
    });
    return body.tenant_access_token;
  })();

  inflightTokens.set(key, pending);
  try {
    return await pending;
  } finally {
    if (inflightTokens.get(key) === pending) inflightTokens.delete(key);
  }
}

async function larkJsonRequest<T>(
  creds: LarkApiCredentials,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  options: LarkRequestOptions = {},
): Promise<T> {
  const baseUrl = (creds.baseUrl ?? larkApiBaseUrl(creds.domain)).replace(/\/+$/, "");
  const doFetch = options.fetch ?? fetch;

  const attempt = async (forceRefresh: boolean) => {
    const token = await getTenantAccessToken(creds, { ...options, forceRefresh });
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    let serialized: BodyInit | undefined;
    if (body instanceof FormData) {
      serialized = body;
    } else if (body !== undefined) {
      headers["Content-Type"] = "application/json; charset=utf-8";
      serialized = JSON.stringify(body);
    }
    const response = await doFetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: serialized,
      signal: options.signal,
    });
    const json = await response.json().catch(() => null) as { code?: number; msg?: string; data?: T } & T | null;
    return { response, json };
  };

  let { response, json } = await attempt(false);
  if (response.status === 401 || (typeof json?.code === "number" && EXPIRED_TOKEN_CODES.has(json.code))) {
    invalidateLarkTokenCache(creds.appId);
    ({ response, json } = await attempt(true));
  }
  if (!response.ok || !json || (typeof json.code === "number" && json.code !== 0)) {
    throw new LarkApiError(`Lark OpenAPI ${method} ${path} failed (${json?.code ?? response.status})`, {
      code: typeof json?.code === "number" ? json.code : undefined,
      httpStatus: response.status,
    });
  }
  return json as T;
}

export type LarkBotInfo = {
  openId: string;
  appName: string;
  activateStatus?: number;
};

/** Validate credentials and fetch the bot's open_id and display name. */
export async function getLarkBotInfo(creds: LarkApiCredentials, options?: LarkRequestOptions): Promise<LarkBotInfo> {
  const res = await larkJsonRequest<{
    bot?: { open_id?: string; app_name?: string; activate_status?: number };
  }>(creds, "GET", "/open-apis/bot/v3/info", undefined, options);
  const openId = res.bot?.open_id?.trim();
  const appName = res.bot?.app_name?.trim();
  if (!openId || !appName) {
    throw new LarkApiError("Lark bot capability is not enabled for this app");
  }
  return { openId, appName, activateStatus: res.bot?.activate_status };
}

export type LarkChatInfo = {
  /** Structural mode from `GET /open-apis/im/v1/chats/:chat_id` (`"p2p"`, `"group"`, `"topic"`). */
  chatMode: "p2p" | "group" | "topic" | string;
  /** Group visibility (`"private"`, `"public"`) when returned; omitted or empty for P2P chats. */
  chatType?: string;
  /** Explicit boolean from Lark API; null when omitted so callers fail closed. */
  external: boolean | null;
  name?: string;
};

/** Inspect a chat to determine whether it is a DM, internal group, or external group. */
export async function getLarkChatInfo(
  creds: LarkApiCredentials,
  chatId: string,
  options?: LarkRequestOptions,
): Promise<LarkChatInfo> {
  const res = await larkJsonRequest<{
    data?: { chat_mode?: string; chat_type?: string; external?: boolean; name?: string };
  }>(creds, "GET", `/open-apis/im/v1/chats/${encodeURIComponent(chatId)}`, undefined, options);
  const data = res.data;
  const chatMode = typeof data?.chat_mode === "string" ? data.chat_mode.trim() : "";
  if (!data || !chatMode) {
    throw new LarkApiError("Lark chat info response missing chat_mode");
  }
  const chatType = typeof data.chat_type === "string" && data.chat_type.trim() ? data.chat_type.trim() : undefined;
  return {
    chatMode,
    ...(chatType ? { chatType } : {}),
    external: typeof data.external === "boolean" ? data.external : null,
    name: typeof data.name === "string" ? data.name : undefined,
  };
}

export async function sendLarkMessage(
  creds: LarkApiCredentials,
  input: {
    receiveId: string;
    receiveIdType?: "chat_id" | "open_id";
    msgType: "text" | "interactive" | "image" | "file";
    content: string;
  },
  options?: LarkRequestOptions,
): Promise<{ messageId: string }> {
  const receiveIdType = input.receiveIdType ?? "chat_id";
  const res = await larkJsonRequest<{ data?: { message_id?: string } }>(
    creds,
    "POST",
    `/open-apis/im/v1/messages?receive_id_type=${encodeURIComponent(receiveIdType)}`,
    { receive_id: input.receiveId, msg_type: input.msgType, content: input.content },
    options,
  );
  const messageId = res.data?.message_id;
  if (!messageId) throw new LarkApiError("Lark send message returned no message_id");
  return { messageId };
}

export async function replyLarkMessage(
  creds: LarkApiCredentials,
  input: {
    messageId: string;
    msgType: "text" | "interactive" | "image" | "file";
    content: string;
    replyInThread?: boolean;
  },
  options?: LarkRequestOptions,
): Promise<{ messageId: string }> {
  const res = await larkJsonRequest<{ data?: { message_id?: string } }>(
    creds,
    "POST",
    `/open-apis/im/v1/messages/${encodeURIComponent(input.messageId)}/reply`,
    {
      msg_type: input.msgType,
      content: input.content,
      ...(input.replyInThread ? { reply_in_thread: true } : {}),
    },
    options,
  );
  const messageId = res.data?.message_id;
  if (!messageId) throw new LarkApiError("Lark reply message returned no message_id");
  return { messageId };
}

export async function updateLarkCard(
  creds: LarkApiCredentials,
  input: { messageId: string; card: Record<string, unknown> },
  options?: LarkRequestOptions,
): Promise<void> {
  await larkJsonRequest(
    creds,
    "PATCH",
    `/open-apis/im/v1/messages/${encodeURIComponent(input.messageId)}`,
    { content: JSON.stringify(input.card) },
    options,
  );
}

/** Read a response body up to `maxBytes` without buffering unbounded streams into memory. */
async function readBoundedBytes(response: Response, maxBytes: number): Promise<Buffer> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw new LarkApiError(`Lark resource exceeds ${maxBytes} byte limit`);
  }
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new LarkApiError(`Lark resource exceeds ${maxBytes} byte limit`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function filenameFromDisposition(header: string | null): string | undefined {
  if (!header) return undefined;
  const star = /filename\*\s*=\s*UTF-8''([^;\r\n]+)/i.exec(header)?.[1];
  if (star) {
    try { return decodeURIComponent(star); } catch { return star; }
  }
  const quoted = /filename\s*=\s*"([^"]+)"/i.exec(header)?.[1];
  if (quoted) return quoted;
  const bare = /filename\s*=\s*([^;\r\n]+)/i.exec(header)?.[1];
  return bare?.trim() || undefined;
}

export async function downloadLarkResource(
  creds: LarkApiCredentials,
  input: { messageId: string; fileKey: string; type: "image" | "file"; maxBytes?: number },
  options: LarkRequestOptions = {},
): Promise<{ bytes: Buffer; mediaType?: string; filename?: string }> {
  const baseUrl = (creds.baseUrl ?? larkApiBaseUrl(creds.domain)).replace(/\/+$/, "");
  const doFetch = options.fetch ?? fetch;
  const maxBytes = input.maxBytes ?? MAX_ATTACHMENT_BYTES;
  const url = `${baseUrl}/open-apis/im/v1/messages/${encodeURIComponent(input.messageId)}/resources/${encodeURIComponent(input.fileKey)}?type=${encodeURIComponent(input.type)}`;

  const attempt = async (forceRefresh: boolean) => {
    const token = await getTenantAccessToken(creds, { ...options, forceRefresh });
    return doFetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      signal: options.signal,
    });
  };

  let response = await attempt(false);
  if (response.status === 401) {
    void response.body?.cancel().catch(() => {});
    invalidateLarkTokenCache(creds.appId);
    response = await attempt(true);
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new LarkApiError(`Lark resource download failed (${response.status})`, { httpStatus: response.status });
  }
  const bytes = await readBoundedBytes(response, maxBytes);
  const contentType = response.headers.get("content-type")?.split(";")[0]?.trim();
  const filename = filenameFromDisposition(response.headers.get("content-disposition"));
  return {
    bytes,
    ...(contentType && contentType !== "application/octet-stream" ? { mediaType: contentType } : {}),
    ...(filename ? { filename } : {}),
  };
}

function larkFileType(filename: string, mimeType?: string): "pdf" | "doc" | "xls" | "ppt" | "mp4" | "opus" | "stream" {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf" || mimeType === "application/pdf") return "pdf";
  if (ext === "doc" || ext === "docx") return "doc";
  if (ext === "xls" || ext === "xlsx") return "xls";
  if (ext === "ppt" || ext === "pptx") return "ppt";
  if (ext === "mp4") return "mp4";
  if (ext === "opus") return "opus";
  return "stream";
}

function isLarkMessageImage(filename: string, mimeType?: string): boolean {
  const mime = mimeType?.toLowerCase();
  if (mime === "image/png" || mime === "image/jpeg" || mime === "image/gif" || mime === "image/webp") return true;
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return ext === "png" || ext === "jpg" || ext === "jpeg" || ext === "gif" || ext === "webp";
}

async function uploadLarkImage(
  creds: LarkApiCredentials,
  input: { data: Buffer; filename: string; mimeType?: string },
  options?: LarkRequestOptions,
): Promise<{ imageKey: string }> {
  const form = new FormData();
  form.set("image_type", "message");
  form.set("image", new Blob([new Uint8Array(input.data)], { type: input.mimeType || "image/png" }), input.filename);
  const res = await larkJsonRequest<{ data?: { image_key?: string } }>(
    creds,
    "POST",
    "/open-apis/im/v1/images",
    form,
    options,
  );
  const imageKey = res.data?.image_key;
  if (!imageKey) throw new LarkApiError("Lark image upload returned no image_key");
  return { imageKey };
}

async function uploadLarkFile(
  creds: LarkApiCredentials,
  input: { data: Buffer; filename: string; mimeType?: string },
  options?: LarkRequestOptions,
): Promise<{ fileKey: string }> {
  const form = new FormData();
  form.set("file_type", larkFileType(input.filename, input.mimeType));
  form.set("file_name", input.filename);
  form.set("file", new Blob([new Uint8Array(input.data)], { type: input.mimeType || "application/octet-stream" }), input.filename);
  const res = await larkJsonRequest<{ data?: { file_key?: string } }>(
    creds,
    "POST",
    "/open-apis/im/v1/files",
    form,
    options,
  );
  const fileKey = res.data?.file_key;
  if (!fileKey) throw new LarkApiError("Lark file upload returned no file_key");
  return { fileKey };
}

/** Upload a workspace file or image and deliver it to a Lark chat or thread. */
export async function sendLarkAttachment(
  creds: LarkApiCredentials,
  input: {
    chatId: string;
    replyToMessageId?: string;
    replyInThread?: boolean;
    filename: string;
    data: Buffer;
    mimeType?: string;
  },
  options?: LarkRequestOptions,
): Promise<{ messageId: string }> {
  if (input.data.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new LarkApiError("File exceeds the 25 MB Lark upload limit");
  }
  const asImage = isLarkMessageImage(input.filename, input.mimeType) && input.data.byteLength <= MAX_IMAGE_BYTES;
  let msgType: "image" | "file";
  let content: string;
  if (asImage) {
    const { imageKey } = await uploadLarkImage(creds, input, options);
    msgType = "image";
    content = JSON.stringify({ image_key: imageKey });
  } else {
    const { fileKey } = await uploadLarkFile(creds, input, options);
    msgType = "file";
    content = JSON.stringify({ file_key: fileKey });
  }
  if (input.replyToMessageId) {
    return replyLarkMessage(creds, {
      messageId: input.replyToMessageId,
      msgType,
      content,
      replyInThread: input.replyInThread,
    }, options);
  }
  return sendLarkMessage(creds, { receiveId: input.chatId, receiveIdType: "chat_id", msgType, content }, options);
}
