import { isPlaceholderEmail } from "./auth/placeholder-email";

/** Maximum addresses per invitation batch, enforced by the UI and POST /api/orgs/{orgId}/invitations/batch. */
export const INVITE_BATCH_MAX = 20;
const MAX_RAW_INVITE_ENTRIES = 200;

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/** Normalize a single email address for invitations, returning null if malformed or a channel placeholder. */
export function normalizeInviteEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  if (!EMAIL.test(email) || isPlaceholderEmail(email)) return null;
  return email;
}

/** Validate one invitation batch: every entry must be an address, and duplicates count once. */
export function normalizeInviteBatch(raw: unknown):
  | { ok: true; emails: string[] }
  | { ok: false; error: "invalid_input" | "INVALID_EMAIL" | "invite_batch_limit"; max?: number } {
  if (!Array.isArray(raw)) return { ok: false, error: "invalid_input" };
  if (raw.length > MAX_RAW_INVITE_ENTRIES) return { ok: false, error: "invite_batch_limit", max: INVITE_BATCH_MAX };
  const emails = new Set<string>();
  for (const entry of raw) {
    const email = typeof entry === "string" ? normalizeInviteEmail(entry) : null;
    if (!email) return { ok: false, error: "INVALID_EMAIL" };
    emails.add(email);
  }
  if (emails.size === 0) return { ok: false, error: "invalid_input" };
  if (emails.size > INVITE_BATCH_MAX) return { ok: false, error: "invite_batch_limit", max: INVITE_BATCH_MAX };
  return { ok: true, emails: [...emails] };
}

/**
 * Split addresses on commas, semicolons or whitespace, including newlines. Accept pasted Name <a@b.com> entries.
 * Lowercase and deduplicate in input order. Preserve unparseable fragments in invalid.
 */
export function parseInviteEmails(text: string): { emails: string[]; invalid: string[] } {
  const emails: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  // For Ann Lee <ann@x.com>, keep only the address in angle brackets.
  const plain = text.replace(/[^,;，；\n<>]*<([^<>]*)>/g, " $1 ");
  for (const raw of plain.split(/[\s,;，；]+/)) {
    const piece = raw.trim();
    if (!piece) continue;
    const email = normalizeInviteEmail(piece);
    if (!email) {
      invalid.push(piece);
      continue;
    }
    if (seen.has(email)) continue;
    seen.add(email);
    emails.push(email);
  }
  return { emails, invalid };
}
