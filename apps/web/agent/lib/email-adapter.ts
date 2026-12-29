import { ResendAdapter, type ResendReceivedEmail, type ResendWebhookPayload } from "@resend/chat-sdk-adapter";
import { Message, parseMarkdown, type AdapterPostableMessage, type Attachment, type WebhookOptions } from "chat";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import type { EmailSettings } from "../../lib/email-channel-config";
import { logEvent } from "../../lib/event-log";
import { claimInboundEmailDedup, isAutomatedEmail, mailbox, normalizedHeaders, verifyInboundAuthentication } from "./email-intake";

const MAX_FILES = 10;
const MAX_BYTES = 25 * 1024 * 1024;
type Download = { filename?: string; content_type?: string; download_url: string; size?: number };
type Received = ResendReceivedEmail & { authentication?: { dmarc?: unknown }; bcc?: string[] };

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

  constructor(private readonly settings: EmailSettings, private readonly fetchImpl: typeof fetch = fetch) {
    super({ ...settings, fromName: "Waka" });
    // In 0.6.1 the verified-event hook is private. Keep handleWebhook and its Svix verification intact.
    this["handleReceivedEmail"] = (event: ResendWebhookPayload, options?: WebhookOptions) => this.receiveEmail(event, options);
  }

  private async api<T>(path: string, payload?: object): Promise<T> {
    const response = await this.fetchImpl(this.origin + path, {
      method: payload ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(30_000),
      headers: { Authorization: "Bearer " + this.settings.apiKey, "Content-Type": "application/json" },
      body: payload && JSON.stringify(payload),
    });
    if (!response.ok) throw new Error(`Resend returned ${response.status}`);
    return response.json();
  }

  private async download(path: string, expected: number) {
    const files: Attachment[] = [];
    const budget = { remaining: MAX_BYTES };
    const list = await this.api<{ data: Download[] }>(path + "/attachments").catch(() => null);
    const items = Array.isArray(list?.data) ? list.data : [];
    for (const item of items.slice(0, MAX_FILES)) {
      if (!item || budget.remaining <= 0 || (item.size ?? 0) > budget.remaining) continue;
      try {
        const url = new URL(item.download_url);
        if (url.protocol !== "https:" && url.origin !== this.origin) continue;
        const buffer = await readBytes(await this.fetchImpl(url.href, { redirect: "error", signal: AbortSignal.timeout(15_000) }), budget);
        files.push({ type: "file", name: item.filename || "attachment", mimeType: item.content_type || "application/octet-stream",
          size: buffer.length, fetchData: async () => buffer });
      } catch {
        // Keep the other files. Never pass a signed download URL or a provider error to the model.
      }
    }
    return { files, skipped: Math.max(expected, items.length) - files.length };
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
    if (!verifyInboundAuthentication(email)) {
      logEvent("email.inbound_rejected", { reason: "dmarc_failed" }, "WARN");
      return;
    }
    const mid = (email.message_id || event.data.message_id || "").trim();
    if (!await claimInboundEmailDedup(id, mid)) return;
    const messageId = mid && !/[\r\n]/.test(mid) ? mid : `<${id}@resend.invalid>`;
    const count = Math.max(email.attachments?.length ?? 0, event.data.attachments?.length ?? 0);
    const { files, skipped } = count ? await this.download(path, count) : { files: [], skipped: 0 };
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
    const body = email.text || (email.html ?? "").replace(/<[^>]+>/g, "").trim();
    const text = skipped ? body + `\n\n[${skipped} attachment(s) unavailable or over the size limit.]` : body;
    const createdAt = email.created_at || event.created_at;
    const message = new Message({
      id, threadId, text, formatted: parseMarkdown(text), isMention: true, attachments: files,
      author: { userId: from, fullName: from, userName: from, isBot: false, isMe: false },
      metadata: { dateSent: new Date(createdAt), edited: false },
      raw: { id, messageId, from, to, cc, subject, createdAt },
    });
    this["getChat"]().processMessage(this, threadId, message, options);
  }

  override async postMessage(threadId: string, message: AdapterPostableMessage) {
    const decoded = this.decodeThreadId(threadId);
    if (!("toAddress" in decoded) || !z.email().safeParse(decoded.toAddress).success) throw new Error("Invalid email thread");
    const { fromAddress } = this.settings;
    const messageId = `<${randomUUID()}@${fromAddress.split("@")[1]}>`;
    const files = typeof message === "object" && "files" in message ? message.files : undefined;
    const attachments = await Promise.all((files ?? []).map(async file => ({
      filename: file.filename, content_type: file.mimeType,
      content: (Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data instanceof Blob ? await file.data.arrayBuffer() : file.data)).toString("base64"),
    })));

    // renderMessage isn't exported. Run the SDK's post on a per-send receiver so concurrent renders never share
    // a transport or Message-ID. The stock transport omits that ID and files from the actual wire request.
    const resolver = this["threadResolver"];
    const send = async (rendered: { html: string; text: string; subject: string; headers?: Record<string, string> }) => {
      // The SDK escapes plain prompts into a single paragraph. Keep numbered options on separate lines.
      const html = typeof message === "string"
        ? rendered.html.replace(/\n/g, "<br>").replace(/(https?:\/\/[^\s<>"&]+\/approvals\/[\w-]+)(?=<\/p>$)/, '<a href="$1">$1</a>')
        : rendered.html;
      const data = await this.api<{ id: string }>("/emails", {
        ...rendered, html, from: `Waka <${fromAddress}>`, reply_to: fromAddress, to: [decoded.toAddress],
        headers: { ...rendered.headers, "Message-ID": messageId }, ...(attachments.length && { attachments }),
      });
      if (!data.id) throw new Error("Missing Resend receipt");
      return { data };
    };
    const receiver = Object.create(this, {
      getResend: { value: async () => ({ emails: { send } }) },
      threadResolver: { value: Object.create(resolver, { trackMessage: { value: () => resolver.trackMessage(threadId, messageId) } }) },
    });
    const sent = await super.postMessage.call(receiver, threadId, message);
    sent.raw.messageId = messageId;
    sent.raw.headers = { ...sent.raw.headers, "Message-ID": messageId };
    return sent;
  }
}
