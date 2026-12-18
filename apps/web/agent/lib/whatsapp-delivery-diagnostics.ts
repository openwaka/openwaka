import { whatsappSenderCountry } from "@waka/db";

import { logEvent } from "../../lib/event-log";
import { record } from "./tool-support";
import type { createBrazilFallback } from "./whatsapp-brazil-fallback";

const MAX_DETAIL_LENGTH = 100;
const EMAIL_PATTERN = /\b[^\s@]+@[^\s@]+\.[^\s@]+\b/g;
const PHONE_DIGIT_RUN = /\+?\d[\d\s().-]{6,}\d/g;

export type WhatsappRecipientTraits = {
  country: string;
  len: number;
  has9: boolean;
  formatted: string;
};

/** Extract strictly PII-free structural traits of a WhatsApp recipient ID (never digits or raw IDs). */
export function whatsappRecipientTraits(recipient: unknown): WhatsappRecipientTraits {
  if (typeof recipient !== "string" || !recipient.trim()) {
    return { country: "unknown", len: 0, has9: false, formatted: "country=unknown len=0 has9=false" };
  }
  const trimmed = recipient.trim();
  const country = whatsappSenderCountry(trimmed) ?? "unknown";
  const stripped = trimmed.replace(/^\+/, "");
  const numeric = /^\d+$/.test(stripped);
  const len = numeric ? stripped.length : 0;
  // Brazil mobile numbers: +55 + 2-digit DDD + optional leading 9 + 8 subscriber digits (13 digits total).
  const has9 = numeric && country === "BR" && stripped.startsWith("55") && stripped.length === 13 && stripped[4] === "9";
  return { country, len, has9, formatted: `country=${country} len=${len} has9=${has9}` };
}

function sanitizeMetaErrorText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(EMAIL_PATTERN, "[redacted]")
    .replace(PHONE_DIGIT_RUN, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatWhatsappFailureDetail(
  errorObj: Record<string, unknown> | null,
  recipient: unknown,
): { reason: string; detail: string } {
  const rawCode = errorObj?.code;
  const code = typeof rawCode === "number" && Number.isFinite(rawCode)
    ? String(Math.trunc(rawCode))
    : typeof rawCode === "string" && /^[a-zA-Z0-9_-]{1,32}$/.test(rawCode.trim())
      ? rawCode.trim()
      : "unknown";
  const reason = `meta_${code}`;
  const title = sanitizeMetaErrorText(errorObj?.title);
  const details = sanitizeMetaErrorText(record(errorObj?.error_data)?.details ?? errorObj?.message);
  let summary = "";
  if (title && details) {
    summary = details.toLowerCase().startsWith(title.toLowerCase()) ? details : `${title}: ${details}`;
  } else {
    summary = title || details;
  }
  const traits = whatsappRecipientTraits(recipient).formatted;
  if (!summary) return { reason, detail: traits.slice(0, MAX_DETAIL_LENGTH) };
  const budget = MAX_DETAIL_LENGTH - 3 - traits.length;
  if (budget <= 0) return { reason, detail: traits.slice(0, MAX_DETAIL_LENGTH) };
  const clipped = summary.length > budget ? summary.slice(0, budget).trimEnd() : summary;
  return { reason, detail: `${clipped} | ${traits}` };
}

/** Log every Meta Cloud API async status failure with PII-free error code and recipient traits. */
export function logWhatsappFailedStatus(status: Record<string, unknown>): void {
  const errors = Array.isArray(status.errors) ? status.errors : [];
  const firstError = record(errors[0]) ?? null;
  const { reason, detail } = formatWhatsappFailureDetail(firstError, status.recipient_id);
  console.warn("WhatsApp async delivery failed", { platform: "whatsapp", reason, detail });
  logEvent("channel.send_failed", { platform: "whatsapp", reason, detail }, "ERROR");
}

function normalizeRecipientId(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/^\+/, "") : "";
}

/** Log a PII-free diagnostic when Meta's POST /messages response normalizes `to` to a different `contacts[0].wa_id`. */
export function inspectWhatsappSendResponse(requestBody: unknown, responseBody: unknown): void {
  let reqObj: Record<string, unknown> | null = null;
  if (typeof requestBody === "string") {
    try {
      reqObj = record(JSON.parse(requestBody));
    } catch {
      return;
    }
  } else {
    reqObj = record(requestBody);
  }
  const requestedTo = normalizeRecipientId(reqObj?.to);
  if (!requestedTo) return;
  const contacts = record(responseBody)?.contacts;
  const returnedWaId = Array.isArray(contacts) ? normalizeRecipientId(record(contacts[0])?.wa_id) : "";
  if (!returnedWaId || requestedTo === returnedWaId) return;
  const toTraits = whatsappRecipientTraits(requestedTo).formatted;
  const waTraits = whatsappRecipientTraits(returnedWaId).formatted;
  console.warn("WhatsApp recipient wa_id mismatch", {
    platform: "whatsapp",
    detail: `to(${toTraits}) != wa_id(${waTraits})`,
  });
}

async function messagesPost(input: Parameters<typeof fetch>[0], init: RequestInit | undefined, phoneNumberId?: string) {
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (method !== "POST") return;
  try {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!url.pathname.endsWith(phoneNumberId ? `/${phoneNumberId}/messages` : "/messages")) return;
    const raw = init?.body ?? (input instanceof Request ? await input.clone().text() : null);
    const body = typeof raw === "string" ? record(JSON.parse(raw)) : null;
    if (body && typeof body.to === "string") return { url, body };
  } catch {
    // Let the underlying fetch handle invalid requests.
  }
}

/** Inspect Meta's response against the recipient actually sent to Graph. */
export function wrapWhatsappFetch(baseFetch: typeof fetch, brazil?: ReturnType<typeof createBrazilFallback>): typeof fetch {
  return async (input, init) => {
    const post = await messagesPost(input, init, brazil?.phoneNumberId);
    if (!post) return baseFetch(input, init);
    const fallback = await brazil?.prepareSend(post.url, post.body).catch(() => {
      console.warn("WhatsApp Brazil route lookup failed");
    });
    const body = fallback?.bodyJson ?? post.body;
    if (body.to !== post.body.to) init = { ...init, body: JSON.stringify(body) };
    const response = await baseFetch(input, init);
    if (response.ok) {
      try {
        const result = await response.clone().json();
        inspectWhatsappSendResponse(body, result);
        await fallback?.accepted(result);
      } catch {
        // A cache or diagnostics error must never turn an accepted send into a second send.
        console.warn("WhatsApp send response tracking failed");
      }
    }
    return response;
  };
}
