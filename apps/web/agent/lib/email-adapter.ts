import { ResendAdapter, type ResendReceivedEmail, type ResendWebhookPayload } from "@resend/chat-sdk-adapter";
import { Message, parseMarkdown, type AdapterPostableMessage, type Attachment, type StateAdapter, type WebhookOptions } from "chat";
import { createHash } from "node:crypto";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { resolveRequestUserId } from "../../lib/auth/session-user";
import type { EmailSettings } from "../../lib/email-channel-config";
import { logEvent } from "../../lib/event-log";
import { resolveEmailMember } from "./email-auth";
import { findHeldEmail, holdEmail } from "./email-confirmation";
import { hasAlignedDkim } from "./email-dkim";
import { claimInboundEmailDedup, isAutomatedEmail, mailbox, normalizedHeaders, hasProviderDmarcPass } from "./email-intake";

const MAX_FILES = 10;
const MAX_BYTES = 25 * 1024 * 1024;
type Download = { id?: string; filename?: string; content_type?: string; download_url: string; size?: number };
type Files = { files: Attachment[]; skipped: number };
type Received = ResendReceivedEmail & {
  authentication?: { dmarc?: unknown } | null;
  raw?: { download_url?: string } | null;
  bcc?: string[];
};

export const confirmationPath = "/eve/v1/email/confirm";
const decision = z.object({ token: z.uuid(), orgId: z.string().min(1), action: z.enum(["confirm", "dismiss"]) });

function emailBody(email: Received) {
  return email.text || (email.html ?? "").replace(/<[^>]+>/g, "").trim();
}

function digest(email: Received) {
  const h = normalizedHeaders(email.headers);
  return createHash("sha256").update(JSON.stringify([email.id, email.from, email.to, email.cc, email.bcc, email.message_id,
    email.created_at, email.subject, emailBody(email), h["in-reply-to"], h.references,
    email.attachments?.map(file => [file.id, file.filename, file.content_type])])).digest("hex");
}

async function readBytes(response: Response, budget: { remaining: number }) {
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > budget.remaining) {
    await response.body?.cancel();
    throw new Error("Attachment unavailable");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    budget.remaining -= value.byteLength;
    if (budget.remaining < 0) {
      await reader.cancel();
      throw new Error("Attachment too large");
    }
    chunks.push(value);
  }
}

export class WakaEmailAdapter extends ResendAdapter {
  private readonly origin = process.env.WAKA_E2E_RESEND_ORIGIN?.replace(/\/$/, "") || "https://api.resend.com";

  constructor(private readonly settings: EmailSettings, private readonly state: StateAdapter, private readonly fetchImpl: typeof fetch = fetch) {
    super({ ...settings, fromName: "Setall" });
    // In 0.6.1 the verified-event hook is private. Keep handleWebhook and its Svix verification intact.
    this["handleReceivedEmail"] = (event: ResendWebhookPayload, options?: WebhookOptions) => this.receiveEmail(event, options);
  }

  private async api<T>(path: string, payload?: object, timeout = 30_000): Promise<T> {
    const response = await this.fetchImpl(this.origin + path, {
      method: payload ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(timeout),
      headers: { Authorization: "Bearer " + this.settings.apiKey, "Content-Type": "application/json" },
      body: payload && JSON.stringify(payload),
    });
    if (!response.ok) throw new Error(`Resend returned ${response.status}`);
    return response.json();
  }

  private async download(path: string, expected: number, confirmed?: Received["attachments"]): Promise<Files> {
    const files: Attachment[] = [];
    const budget = { remaining: MAX_BYTES };
    const list = await this.api<{ data: Download[] }>(path + "/attachments").catch(() => null);
    const items = Array.isArray(list?.data) ? list.data : [];
    if (confirmed && (items.length !== expected || confirmed.some(file => !items.some(item => item.id === file.id)))) {
      throw new Error("Attachment list unavailable");
    }
    for (const item of items.slice(0, MAX_FILES)) {
      if (!item || budget.remaining <= 0 || (item.size ?? 0) > budget.remaining) continue;
      try {
        const url = new URL(item.download_url);
        if (url.protocol !== "https:" && url.origin !== this.origin) throw new Error("Invalid attachment URL");
        const buffer = await readBytes(await this.fetchImpl(url.href, { redirect: "error", signal: AbortSignal.timeout(15_000) }), budget);
        files.push({ type: "file", name: item.filename || "attachment", mimeType: item.content_type || "application/octet-stream",
          size: buffer.length, fetchData: async () => buffer });
      } catch (error) {
        if (confirmed) throw error;
        // Keep the other files. Never pass a signed download URL or a provider error to the model.
      }
    }
    return { files, skipped: Math.max(expected, items.length) - files.length };
  }

  private async checkSignature(email: Received, from: string) {
    if (!email.raw?.download_url) return false;
    try {
      const url = new URL(email.raw.download_url);
      if (url.protocol !== "https:") return false;
      const response = await this.fetchImpl(url.href, { redirect: "error", signal: AbortSignal.timeout(5000) });
      return await hasAlignedDkim(await readBytes(response, { remaining: MAX_BYTES }), from);
    } catch {
      return false;
    }
  }

  // Both routes run inside the Chat SDK webhook context required by bridge.send.
  // The console can name only a held message, never supply an event or its contents.
  override async handleWebhook(request: Request, options?: WebhookOptions) {
    if (new URL(request.url).pathname !== confirmationPath) return super.handleWebhook(request, options);
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return new Response(null, { status: 415 });
    const userId = await resolveRequestUserId(request);
    if (!userId) return new Response(null, { status: 401 });
    const input = decision.safeParse(await request.json().catch(() => null));
    if (!input.success) return new Response(null, { status: 400 });
    const { orgId, token, action } = input.data;
    const held = await findHeldEmail(userId, orgId, token);
    const unavailable = () => new Response(null, { status: 410 });
    if (!held) return unavailable();
    if (action === "dismiss") {
      if (!await held.consume()) return unavailable();
    } else {
      const { id } = held.mail;
      const path = "/emails/receiving/" + encodeURIComponent(id);
      // Finish fallible reads before consuming either the confirmation or the delivery keys.
      let email: Received;
      let prepared: Files | undefined;
      try {
        email = await this.api<Received>(path);
        if (email.id !== id || mailbox(email.from) !== held.mail.email || digest(email) !== held.mail.digest) return unavailable();
        if (email.attachments?.length) prepared = await this.download(path, email.attachments.length, email.attachments);
      } catch {
        return new Response(null, { status: 503 });
      }
      if (!await held.consume()) return unavailable();
      if (!await this.dispatch(email, options, { memberId: held.mail.memberId, prepared })) return unavailable();
      await held.afterConfirmation();
    }
    captureProductEvent("waka_email_confirmation", { orgId, userId }, { outcome: action === "confirm" ? "confirmed" : "dismissed" });
    return Response.json({ ok: true });
  }

  private async receiveEmail(event: ResendWebhookPayload, options?: WebhookOptions) {
    const id = event.data.email_id;
    const path = "/emails/receiving/" + encodeURIComponent(id);
    const email = await this.api<Received>(path);
    const ownAddresses = [this.settings.fromAddress, this.settings.inboundAddress];
    const to = email.to ?? event.data.to, cc = email.cc ?? event.data.cc ?? [];
    if (![...to, ...cc, ...(email.bcc ?? event.data.bcc ?? [])].some(address => ownAddresses.includes(mailbox(address)))) return;
    const from = mailbox(email.from);
    const headers = normalizedHeaders(email.headers);
    if (!z.email().safeParse(from).success || isAutomatedEmail({ from, headers, ownAddresses })) return;
    if (email.id !== id) return;
    if (!hasProviderDmarcPass(email)) {
      const owner = await resolveEmailMember(from);
      if (!owner) {
        logEvent("email.inbound_rejected", { reason: "dmarc_failed" }, "WARN");
        return;
      }
      // A blind copy is not evidence that the member signed a request addressed to Waka.
      if (![...(email.to ?? []), ...(email.cc ?? [])].some(address => ownAddresses.includes(mailbox(address))) ||
          !await this.checkSignature(email, from)) {
        const body = emailBody(email);
        await holdEmail(owner, {
          id, mid: (email.message_id || event.data.message_id || "").trim(), receivedAt: email.created_at || event.created_at,
          subject: (email.subject ?? "").slice(0, 250),
          preview: body.length > 600 ? body.slice(0, 600) + "…" : body, attachments: email.attachments?.length ?? 0, digest: digest(email),
        });
        return;
      }
    }
    await this.dispatch(email, options, undefined, event);
  }

  private async dispatch(email: Received, options?: WebhookOptions, confirmation?: { memberId: string; prepared?: Files }, event?: ResendWebhookPayload) {
    const { id } = email;
    const path = "/emails/receiving/" + encodeURIComponent(id);
    const from = mailbox(email.from);
    const headers = normalizedHeaders(email.headers);
    const to = email.to ?? event?.data.to ?? [], cc = email.cc ?? event?.data.cc ?? [];
    const mid = (email.message_id || event?.data.message_id || "").trim();
    if (!await claimInboundEmailDedup(id, mid)) return false;
    const messageId = mid && !/[\r\n]/.test(mid) ? mid : `<${id}@resend.invalid>`;
    const count = Math.max(email.attachments?.length ?? 0, event?.data.attachments?.length ?? 0);
    const { files, skipped } = confirmation?.prepared ?? (count ? await this.download(path, count) : { files: [], skipped: 0 });
    const resolver = this["threadResolver"];
    // References are user-controlled. The SDK searches by message ID alone, so scope its lookup before it tracks a reply.
    const state = resolver.state;
    const scoped = Object.create(resolver) as typeof resolver;
    if (state) {
      scoped.state = Object.create(state, { get: { value: async (key: string) => {
        const value: string | null = await state.get(key);
        return value?.startsWith(`resend:${from}:`) ? value : null;
      } } });
    }
    const threadId = await scoped.resolveThreadId({
      toAddress: from, messageId, inReplyTo: headers["in-reply-to"], references: headers.references,
    });
    if (!threadId.startsWith(`resend:${from}:`)) return;
    const subject = (email.subject ?? "").replace(/[\r\n]+/g, " ");
    await resolver.trackSubject(threadId, subject);
    // Several replies (a file, an approval, the answer) can all have the same incoming parent.
    await this.state.set("reply-parent:" + threadId, messageId, 30 * 24 * 60 * 60 * 1000);
    const body = emailBody(email);
    const text = skipped ? body + `\n\n[${skipped} attachment(s) unavailable or over the size limit.]` : body;
    const createdAt = email.created_at || event?.created_at || "";
    const message = new Message({
      id, threadId, text, formatted: parseMarkdown(text), isMention: true, attachments: files,
      author: { userId: from, fullName: from, userName: from, isBot: false, isMe: false },
      metadata: { dateSent: new Date(createdAt), edited: false },
      raw: { id, messageId, from, to, cc, subject, createdAt, confirmedMemberId: confirmation?.memberId },
    });
    this["getChat"]().processMessage(this, threadId, message, options);
    return true;
  }

  override async postMessage(threadId: string, message: AdapterPostableMessage) {
    const decoded = this.decodeThreadId(threadId);
    if (!("toAddress" in decoded) || !z.email().safeParse(decoded.toAddress).success) throw new Error("Invalid email thread");
    const { fromAddress } = this.settings;
    // Eve can restore a thread in a worker that never ran the webhook or initialized the Chat bot.
    await this.state.connect();
    const resolver = this["threadResolver"];
    resolver.state = this.state;
    const parent = await this.state.get<string>("reply-parent:" + threadId);
    const files = typeof message === "object" && "files" in message ? message.files : undefined;
    const attachments = await Promise.all((files ?? []).map(async file => ({
      filename: file.filename, content_type: file.mimeType,
      content: (Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data instanceof Blob ? await file.data.arrayBuffer() : file.data)).toString("base64"),
    })));

    // The SDK renderer is private. Keep its transport and receipt local to this send.
    let messageId: string | undefined;
    const send = async (rendered: { html: string; text: string; subject: string; headers?: Record<string, string> }) => {
      // The SDK escapes plain prompts into a single paragraph. Keep numbered options on separate lines.
      const html = typeof message === "string"
        ? rendered.html.replace(/\n/g, "<br>").replace(/(https?:\/\/[^\s<>"&]+\/approvals\/[\w-]+)(?=<\/p>$)/, '<a href="$1">$1</a>')
        : rendered.html;
      const data = await this.api<{ id: string }>("/emails", {
        ...rendered, html, from: `Setall <${fromAddress}>`, reply_to: fromAddress, to: [decoded.toAddress],
        headers: { ...rendered.headers, ...(parent && { "In-Reply-To": parent }) }, ...(attachments.length && { attachments }),
      });
      if (!data.id) throw new Error("Missing Resend receipt");
      // The send receipt is an API ID. Only the delivered RFC Message-ID can match a later reply.
      // If it isn't available yet, References still contains the original incoming message.
      const sent = await this.api<{ message_id?: string | null }>("/emails/" + encodeURIComponent(data.id), undefined, 3_000).catch(() => null);
      messageId = sent?.message_id?.trim();
      return { data };
    };
    const receiver = Object.create(this, {
      getResend: { value: async () => ({ emails: { send } }) },
      threadResolver: { value: Object.create(resolver, { trackMessage: { value: () => messageId && resolver.trackMessage(threadId, messageId) } }) },
    });
    const sent = await super.postMessage.call(receiver, threadId, message);
    sent.raw.messageId = messageId ?? "";
    sent.raw.headers = { ...sent.raw.headers, ...(parent && { "In-Reply-To": parent }), ...(messageId && { "Message-ID": messageId }) };
    return sent;
  }
}
