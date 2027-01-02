import { db } from "@waka/db";

import { captureProductEvent } from "../analytics/product-server";
import { emailCreditRequest } from "../billing/billing-email";
import { emailTeamAdmins, noticeEmail } from "../notification-emails";
import type { ListedPlugin } from "../plugin-list";
import type { OrgActor } from "./org-context";

type Outcome = "sent" | "rate_limited" | "email_unavailable" | "no_admin_email" | "email_failed";
const COOLDOWN_MS = 10 * 60_000;
const requests = new Map<string, number>();

const requestKey = ({ organizationId, userId }: OrgActor, subject: string) => [organizationId, userId, subject].join(":");

function coolingDown(actor: OrgActor, subject: string, now = Date.now()) {
  return now - (requests.get(requestKey(actor, subject)) ?? -Infinity) < COOLDOWN_MS;
}

/** Email a member's request to the team's admins. One per member, team and subject every 10 minutes per process. */
async function askAdmins(member: OrgActor, subject: string, record: (outcome: Outcome) => void,
  email: (requester: string) => ReturnType<typeof emailTeamAdmins>) {
  const key = requestKey(member, subject);
  const now = Date.now();
  if (coolingDown(member, subject, now)) {
    record("rate_limited");
    return { ok: false as const, status: 429, error: "rate_limited" as const };
  }
  // Taken before any await, so parallel requests send one email. Cleared below when nothing was sent.
  requests.set(key, now);
  let sent: Awaited<ReturnType<typeof email>> = null;
  try {
    const user = await db.query.user.findFirst({ where: { id: member.userId }, columns: { name: true, email: true } }).then((row) => row ?? null);
    sent = await email(user?.name.trim() || user?.email || "");
  } finally {
    if (!sent?.admins.length) requests.delete(key);
  }
  record(sent === null ? "email_unavailable" : sent.recipients === 0 ? "no_admin_email"
    : sent.admins.length === 0 ? "email_failed" : "sent");
  if (sent === null) return { ok: false as const, status: 503, error: "email_unavailable" as const };
  if (sent.recipients === 0) return { ok: false as const, status: 409, error: "no_admin_email" as const };
  if (sent.admins.length === 0) return { ok: false as const, status: 502, error: "email_failed" as const };
  return { ok: true as const, admins: sent.admins };
}

export const creditRequestCoolingDown = (actor: OrgActor) => coolingDown(actor, "credits");

export function requestCredits(member: OrgActor) {
  const { organizationId: orgId, userId, source } = member;
  return askAdmins(member, "credits", outcome => captureProductEvent("waka_credit_request_sent", { orgId, userId, source }, { outcome }),
    requester => emailCreditRequest(orgId, requester));
}

/** The email opens the Integrations page at this plugin, where an admin sees the preview before anything is installed. */
export function requestPlugin(member: OrgActor, { id, name }: ListedPlugin) {
  const { organizationId: orgId, userId, source } = member;
  return askAdmins(member, "plugin:" + id, outcome => captureProductEvent("waka_plugin_request_sent", { orgId, userId, source }, { outcome }),
    requester => emailTeamAdmins(orgId, (to, locale, team) => noticeEmail(to, locale, {
      kind: "plugin_requested", organizationId: orgId, team, member: requester, plugin: name, path: "/connector?q=" + encodeURIComponent(name),
    })));
}
