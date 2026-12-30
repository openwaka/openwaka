import { logEvent } from "./event-log";

export type EmailMessage = { to: string; subject: string; text: string; html: string; idempotencyKey?: string };
export type EmailSender = (message: EmailMessage) => Promise<void>;

type Env = Record<string, string | undefined>;

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const DOMAINS_ENDPOINT = "https://api.resend.com/domains";
const SEND_TIMEOUT_MS = 10_000;
const DOMAIN_LOOKUP_TIMEOUT_MS = 3_000;
const VERIFIED_DOMAIN_TTL_MS = 5 * 60_000;
const NO_DOMAIN_TTL_MS = 60_000;

type DomainCacheEntry = { expiresAt: number; lastVerifiedDomain: string | null; value: Promise<string | null> };
const domainsByKey = new Map<string, DomainCacheEntry>();

export function hasResendKey(env: Env = process.env): boolean {
  return Boolean(env.RESEND_API_KEY?.trim());
}

async function discoverDomain(key: string, fetchImpl: typeof fetch): Promise<string | null | undefined> {
  try {
    const response = await fetchImpl(DOMAINS_ENDPOINT, {
      headers: { Authorization: `Bearer ${key}` },
      cache: "no-store",
      signal: AbortSignal.timeout(DOMAIN_LOOKUP_TIMEOUT_MS),
    });
    if (!response.ok) return response.status >= 500 || response.status === 429 || response.status === 408 ? undefined : null;
    const { data } = await response.json() as {
      data?: Array<{ name?: string; status?: string; capabilities?: { sending?: string } }>;
    };
    if (!Array.isArray(data)) return undefined;
    const verified = data.flatMap((domain) =>
      domain?.status === "verified" && domain.capabilities?.sending !== "disabled" &&
      typeof domain.name === "string" && domain.name.trim()
        ? [domain.name.trim().toLowerCase()]
        : [],
    );
    return verified.sort()[0] ?? null;
  } catch {
    return undefined;
  }
}

function verifiedDomain(key: string, fetchImpl: typeof fetch): Promise<string | null> {
  const cached = domainsByKey.get(key);
  if (cached && Date.now() < cached.expiresAt) return cached.value;
  const entry: DomainCacheEntry = {
    expiresAt: Infinity,
    lastVerifiedDomain: cached?.lastVerifiedDomain ?? null,
    value: discoverDomain(key, fetchImpl).then((domain) => {
      // A successful listing can withdraw a domain. A transient failure cannot.
      if (domain !== undefined) entry.lastVerifiedDomain = domain;
      entry.expiresAt = Date.now() + (domain ? VERIFIED_DOMAIN_TTL_MS : NO_DOMAIN_TTL_MS);
      return entry.lastVerifiedDomain;
    }),
  };
  domainsByKey.set(key, entry);
  return entry.value;
}

/** Resolve a sending domain from the override or from the domains available to the Resend key. */
export async function emailSenderFromEnv(env: Env = process.env, fetchImpl: typeof fetch = fetch): Promise<EmailSender | null> {
  const key = env.RESEND_API_KEY?.trim();
  if (!key) return null;
  const domain = env.RESEND_EMAIL_DOMAIN?.trim() || await verifiedDomain(key, fetchImpl);
  if (!domain) return null;
  const from = `Waka <noreply@${domain}>`;
  return async (message) => {
    const response = await fetchImpl(RESEND_ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json",
        ...(message.idempotencyKey && { "Idempotency-Key": message.idempotencyKey }) },
      body: JSON.stringify({ from, to: [message.to], subject: message.subject, text: message.text, html: message.html }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    }).catch((error: unknown) => {
      logEvent("email.send_failed", { reason: error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network" }, "ERROR");
      throw new Error("email_send_failed");
    });
    if (!response.ok) {
      logEvent("email.send_failed", { reason: `http_${response.status}` }, "ERROR");
      throw new Error(`email_send_failed status=${response.status}`);
    }
  };
}

/** Escape user input and links before including them in email HTML. */
export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
