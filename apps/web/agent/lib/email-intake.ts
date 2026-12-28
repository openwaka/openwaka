import { db, tables } from "@waka/db";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { createHash } from "node:crypto";

type EmailHeaders = Record<string, string>;

export function normalizedHeaders(headers?: EmailHeaders | null) {
  const result: EmailHeaders = Object.create(null);
  for (const [name, value] of Object.entries(headers ?? {})) {
    const key = name.toLowerCase();
    result[key] = [result[key], value].filter(Boolean).join(" ").trim();
  }
  return result;
}

export function mailbox(from: string) {
  const value = from.trim();
  return (/^[^<>]*<([^<>]+)>$/.exec(value)?.[1] ?? value).trim().toLowerCase();
}

export function isAutomatedEmail(input: { from: string; headers?: EmailHeaders; ownAddresses: readonly string[] }) {
  const from = mailbox(input.from);
  const h = normalizedHeaders(input.headers);
  return input.ownAddresses.some(address => mailbox(address) === from) ||
    /^(?:no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounce|bounces|autoresponder|notifications?)(?:[+.-]|$)/i.test(from.split("@")[0]!) ||
    ("auto-submitted" in h && h["auto-submitted"]?.toLowerCase() !== "no") ||
    /\b(?:bulk|list|junk|auto_reply|auto-reply)\b/i.test(h.precedence ?? "") ||
    /\b(?:all|oof|autoreply)\b/i.test(h["x-auto-response-suppress"] ?? "") ||
    Boolean(h["x-autoreply"] || h["x-autorespond"] || h["list-id"]);
}

export function verifyInboundAuthentication(email: { authentication?: { dmarc?: unknown } | null }) {
  const result = email.authentication?.dmarc;
  return typeof result === "string" && result.toLowerCase() === "pass";
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const cache = tables.chatStateCache;

// Expired keys can still be present before the next cache sweep. Only the insert decides who won.
async function claim(keyPrefix: string, keys: string[], days: number) {
  await db.delete(cache).where(and(eq(cache.keyPrefix, keyPrefix), inArray(cache.cacheKey, keys), lte(cache.expiresAt, sql`now()`)));
  const rows = await db.insert(cache).values(keys.map(cacheKey => ({
    keyPrefix, cacheKey, value: "1", expiresAt: sql`now() + ${days} * interval '1 day'`,
  }))).onConflictDoNothing().returning({ key: cache.cacheKey });
  return rows.length === keys.length;
}

export function claimInboundEmailDedup(emailId: string, messageId?: string | null) {
  const mid = messageId?.trim().replace(/^<([^<>]+)>$/, "$1").trim().toLowerCase();
  return claim("openwaka:email-dedup", ["id:" + emailId, ...(mid ? ["mid:" + hash(mid)] : [])], 7);
}

export function shouldSendUnknownSenderNotice(senderEmail: string) {
  return claim("openwaka:email-unknown", [hash(mailbox(senderEmail))], 1);
}

export function extractTopReplyForApproval(text: string) {
  return text.split(/^(?:On .+ wrote:\s*$|在 .+ 写道[：:]\s*$|-{2,}\s*Original Message\s*-{2,}|From:\s+|>)/im, 1)[0]!.trim();
}

export function formatInboundEmailPrompt(input: {
  subject: string; from: string; to: string[]; cc?: string[]; body: string; ownAddresses: readonly string[];
}) {
  const own = new Set([...input.ownAddresses, input.from].map(mailbox));
  const other = (address: string) => !own.has(mailbox(address));
  const to = input.to.filter(other), cc = input.cc?.filter(other) ?? [];
  const lines = [`Subject: ${input.subject}`];
  if (to.length) lines.push("To: " + to.join(", "));
  if (cc.length) lines.push("Cc: " + cc.join(", "));
  if (to.length || cc.length) lines.push("Replies go only to the sender.");
  return lines.join("\n") + "\n\n" + input.body;
}
