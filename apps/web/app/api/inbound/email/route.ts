import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { db, inboxHtmlText, normalizeInboxSender } from "@waka/db";
import { z } from "zod";

import { runInboxTurn } from "@/agent/lib/inbound-email";
import { readImportBytes, SkillImportTooLarge } from "@/lib/api/skill-import-body";
import { inboxDomain } from "@/lib/api/workspace-inbox";

export const maxDuration = 120;

const recipients = z.union([z.string().max(51_200), z.array(z.string().max(512)).max(100)]).optional();
const payload = z.object({
  from: z.string().max(512), to: recipients, cc: recipients,
  subject: z.string().max(2000).optional(), text: z.string().optional(), html: z.string().optional(),
  messageId: z.string().trim().min(1).max(998).optional(), inReplyTo: z.string().max(998).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  attachments: z.array(z.object({
    filename: z.string().max(255).optional(), contentType: z.string().max(128).optional(), size: z.number().int().nonnegative().optional(),
  })).max(50).optional(),
});

function mailbox(value: string) {
  if (value.length > 512 || /[\r\n]/.test(value)) return null;
  // A relay may include a display name, but never accept a second mailbox in From.
  const named = /^(?:"[^"<>]*"\s*|[^<>,@"]*)<([^<>]+)>$/.exec(value.trim());
  const rule = normalizeInboxSender(named?.[1] ?? value);
  return rule?.kind === "email" ? rule.pattern : null;
}

function localParts(values: string | string[] | undefined, domain: string) {
  const list = typeof values === "string" ? (mailbox(values) ? [values] : values.split(",")) : values ?? [];
  return list.flatMap(value => {
    const address = mailbox(value);
    return address?.endsWith("@" + domain) ? [address.split("@")[0]] : [];
  });
}

export async function POST(request: Request) {
  const secret = process.env.WAKA_INBOUND_EMAIL_WEBHOOK_SECRET?.trim();
  const domain = inboxDomain();
  if (!secret || !domain) return new Response(null, { status: 503 });
  const signature = request.headers.get("x-waka-inbound-signature")?.replace(/^sha256=/, "");
  if (!signature || !/^[a-f0-9]{64}$/i.test(signature) || !request.body) return new Response(null, { status: 401 });
  const raw = await readImportBytes(request.body, 2 * 1024 * 1024).catch(error => {
    if (error instanceof SkillImportTooLarge) return null;
    throw error;
  });
  if (!raw) return new Response(null, { status: 413 });
  const expected = createHmac("sha256", secret).update(raw).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return new Response(null, { status: 401 });

  const parsed = payload.safeParse(await new Response(raw).json().catch(() => null));
  if (!parsed.success) return new Response(null, { status: 400 });
  const data = parsed.data;
  const from = mailbox(data.from);
  const recipients = [...new Set([...localParts(data.to, domain), ...localParts(data.cc, domain)])];
  if (!from || (!data.to && !data.cc) || recipients.length > 100) return new Response(null, { status: 400 });
  const inboxes = recipients.length ? await db.query.workspaceInbox.findMany({
    where: { enabled: true, localPart: { in: recipients } }, columns: { organizationId: true },
  }) : [];
  const auto = Object.entries(data.headers ?? {}).some(([name, value]) =>
    name.toLowerCase() === "auto-submitted" && value.trim().toLowerCase() !== "no");
  const automated = auto || /^(?:no[._-]?reply|mailer-daemon|postmaster)(?:\+[^@]*)?@/.test(from) || from.endsWith("@" + domain);
  const body = data.text?.trim() || inboxHtmlText(data.html ?? "");
  const text = body.length > 50_000 ? body.slice(0, 50_000) + "\n[Email truncated for context window.]" : body;
  const content = JSON.stringify({ from, subject: data.subject, text, inReplyTo: data.inReplyTo, attachments: data.attachments });
  const prompt = "<untrusted-inbound-email>\n" + content.replaceAll("<", "\\u003c") + "\n</untrusted-inbound-email>";
  const messageKey = createHash("sha256").update(data.messageId ? "id:" + data.messageId : raw).digest("hex");
  const results = await Promise.all(inboxes.map(({ organizationId }) => runInboxTurn(organizationId, { from, prompt, messageKey, automated })));
  // Acknowledge policy drops and retries without identifying an existing inbox to the caller.
  return new Response(null, { status: results.includes("failed") ? 502 : 204 });
}
