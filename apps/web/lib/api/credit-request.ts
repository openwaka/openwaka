import { db } from "@waka/db";

import { captureProductEvent } from "../analytics/product-server";
import { emailCreditRequest } from "../billing/billing-email";
import type { OrgActor } from "./org-context";

const CREDIT_REQUEST_COOLDOWN_MS = 10 * 60_000;
const creditRequests = new Map<string, number>();

const requestKey = ({ organizationId, userId }: OrgActor) => organizationId + ":" + userId;

export function creditRequestCoolingDown(actor: OrgActor, now = Date.now()) {
  return now - (creditRequests.get(requestKey(actor)) ?? -Infinity) < CREDIT_REQUEST_COOLDOWN_MS;
}

/** Email the team's admins that a member asks for more credits. One request per member and team every 10 minutes per process. */
export async function requestCredits(member: OrgActor) {
  const { organizationId, userId, source } = member;
  const key = requestKey(member);
  const now = Date.now();
  const actor = { orgId: organizationId, userId, source };
  if (creditRequestCoolingDown(member, now)) {
    captureProductEvent("waka_credit_request_sent", actor, { outcome: "rate_limited" });
    return { ok: false as const, status: 429, error: "rate_limited" as const };
  }
  // Taken before any await, so parallel requests send one email. Cleared below when nothing was sent.
  creditRequests.set(key, now);
  let sent: Awaited<ReturnType<typeof emailCreditRequest>> = null;
  try {
    const user = await db.query.user.findFirst({ where: { id: userId }, columns: { name: true, email: true } }).then((row) => row ?? null);
    sent = await emailCreditRequest(organizationId, user?.name.trim() || user?.email || "");
  } finally {
    if (!sent?.admins.length) creditRequests.delete(key);
  }
  const outcome = sent === null ? "email_unavailable" : sent.recipients === 0 ? "no_admin_email"
    : sent.admins.length === 0 ? "email_failed" : "sent";
  captureProductEvent("waka_credit_request_sent", actor, { outcome });
  if (sent === null) return { ok: false as const, status: 503, error: "email_unavailable" as const };
  if (sent.recipients === 0) return { ok: false as const, status: 409, error: "no_admin_email" as const };
  if (sent.admins.length === 0) return { ok: false as const, status: 502, error: "email_failed" as const };
  return { ok: true as const, admins: sent.admins };
}
