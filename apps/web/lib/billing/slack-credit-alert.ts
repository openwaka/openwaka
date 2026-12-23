import { db, readCreditBalance, readCreditPeriod, transaction } from "@waka/db";
import type { CreditUsageAlert } from "@waka/db/credits";

import { scheduledSlackMember } from "../../agent/lib/slack-member";
import { requestSlack } from "../../agent/lib/slack-webhook";
import { afterResponse } from "../after-response";
import { captureProductEvent } from "../analytics/product-server";
import { readRunway } from "../api/billing-usage";
import { logEvent } from "../event-log";
import { emailLocale } from "../locale";
import type { teamAdminRecipients } from "../notification-emails";
import { slackConnectionForTeam } from "../slack-connection";
import { creditDm } from "./credit-dm";
import { claimUsageAlert, clearLowCreditNotice, holdLowCreditNotice } from "./low-credit-notice";
import { findCurrentSubscription } from "./stripe";
import { configuredAutoTopUp, lockTeamBilling, teamBillingTransaction } from "./top-ups";

type Admins = NonNullable<Awaited<ReturnType<typeof teamAdminRecipients>>>;
export type CreditAlert = (CreditUsageAlert & { runOutAt?: string | null }) | { limitLevel: 80 | 100 };

async function details(organizationId: string, alert: CreditAlert, balance: bigint) {
  if ("level" in alert && alert.level !== 100) return { ...alert, automatic: false };
  const budget = "limitLevel" in alert;
  const [period, runway, automatic] = await Promise.all([
    readCreditPeriod(organizationId),
    budget ? readRunway(db, organizationId, balance, new Date()) : null,
    budget || configuredAutoTopUp(organizationId).then(settings => settings?.mode === "card"),
  ]);
  return {
    ...alert, automatic, remainingMicros: balance.toString(), runOutAt: runway?.runOutAt,
    usedMicros: (period.amountMicros - period.remainingMicros).toString(), allowanceMicros: period.amountMicros.toString(),
    periodEndsAt: period.endsAt?.toISOString() ?? null,
  };
}

async function deliver(organizationId: string, teamId: string, admins: Admins, alert: CreditAlert, balance: bigint) {
  const signal = AbortSignal.timeout(5_000);
  const connection = await slackConnectionForTeam(teamId, true);
  if (connection?.organizationId !== organizationId) return "disconnected";
  const { botToken } = connection;
  const notice = await details(organizationId, alert, balance);
  // An unmatched account needs the chat fallback, but is not a Slack outage.
  let failed = false;
  const results = await Promise.allSettled(admins.recipients.map(async user => {
    const person = await scheduledSlackMember(botToken, teamId, organizationId, user.email, undefined, signal, () => { failed = true; });
    if (!person || !/^[UW][A-Z0-9]+$/.test(person.slackUserId)) return false;
    let { emailConfirmed } = person;
    if (emailConfirmed === undefined) {
      // Slack documents this field for users.info, but not for the email lookup.
      const info = await requestSlack({ botToken, signal }, "users.info", { user: person.slackUserId }).catch(() => null);
      if (info?.ok !== true) failed = true;
      emailConfirmed = (info?.user as { is_email_confirmed?: boolean } | undefined)?.is_email_confirmed;
    }
    if (emailConfirmed !== true) return false;
    const tasks = "level" in alert && alert.level === 90 ? await db.query.reminder.findMany({
      where: {
        organizationId, status: "active", executionMode: "turn", capMicros: { isNull: true }, nextRunAt: { isNotNull: true },
        OR: [{ visibility: "org" }, { visibility: "personal", createdByUserId: user.id }],
      },
      columns: { title: true }, orderBy: { nextRunAt: "asc", id: "asc" }, limit: 3,
    }) : [];
    // The admin or workspace may have changed while Slack was answering.
    const current = await db.query.member.findFirst({
      where: {
        id: person.id, organizationId, userId: user.id, role: "admin", user: { email: user.email, emailVerified: true },
        organization: { slackConnection: { id: connection.id, slackTeamId: teamId } },
      },
      columns: { id: true },
    });
    if (!current) return false;
    if (signal.aborted) { failed = true; return false; }
    // A Slack user ID opens their DM even without im:write. Never accept a channel ID as the destination.
    const post = await requestSlack({ botToken, signal }, "chat.postMessage", {
      channel: person.slackUserId, ...creditDm(admins.name, emailLocale(user.locale), notice, tasks.map(task => task.title)),
    }).catch(() => null);
    if (post?.ok !== true) {
      failed = true;
      return false;
    }
    return typeof post.channel === "string" && /^D[A-Z0-9]+$/.test(post.channel);
  }));
  if (failed) logEvent("channel.send_failed", { platform: "slack", reason: "credit_dm" }, "WARN");
  const sent = results.filter(result => result.status === "fulfilled" && result.value).length;
  return !sent ? "none" : sent === results.length ? "all" : "partial";
}

/** Slack never holds up a Stripe webhook or a top-up. Keep the original balance so a refill during delivery cancels the warning. */
export async function scheduleCreditDms(organizationId: string, admins: Admins, alert: CreditAlert) {
  const started = new Date();
  const budget = "limitLevel" in alert;
  const kind = budget ? "budget" : alert.level === 100 ? "empty" : "usage";
  const hold = budget ? alert.limitLevel === 100 && "capped" : alert.level !== 100 && "low";
  if (!admins.recipients.length) return hold ? holdLowCreditNotice(organizationId, hold) : undefined;
  const workspace = await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } }).catch(() => null);
  const finish = async (outcome: "all" | "partial" | "none" | "disconnected", balance?: bigint) => {
    if (hold && outcome === "all") await clearLowCreditNotice(organizationId, started);
    else if (hold) await holdLowCreditNotice(organizationId, hold, balance);
    captureProductEvent("waka_credit_dm_finished", { orgId: organizationId, source: "system" }, { kind, outcome });
  };
  if (!workspace) return finish("disconnected");
  afterResponse(async () => {
    let balance: bigint | undefined;
    let outcome: Awaited<ReturnType<typeof deliver>>;
    try {
      if (budget) {
        // A settings check can hit the same cap again without paying another invoice.
        const [subscription, settings] = await Promise.all([findCurrentSubscription(organizationId), configuredAutoTopUp(organizationId)]);
        const periodKey = ["budget", subscription?.periodStart?.toISOString(), settings?.periodLimitMicros].join(":");
        if (!await claimUsageAlert(organizationId, { periodKey, level: alert.limitLevel })) return;
      }
      if (!budget && alert.level === 100) {
        // Another spend may still be paying for a top-up. Wait for its lock, then skip the DM if credits arrived.
        balance = await transaction(async tx => {
          await lockTeamBilling(tx, organizationId);
          return readCreditBalance(organizationId, tx);
        }, teamBillingTransaction);
        if (balance > BigInt(0)) return;
      } else balance = budget ? await readCreditBalance(organizationId) : BigInt(alert.remainingMicros);
      outcome = await deliver(organizationId, workspace.slackTeamId, admins, alert, balance);
    } catch {
      outcome = "none";
    }
    await finish(outcome, balance).catch(() => console.warn("[billing] Could not update the low-credit warning"));
  });
}
