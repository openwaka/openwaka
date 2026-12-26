import { db, readAvailableCredits, readCreditPeriod } from "@waka/db";
import { billingEnabled, readCreditUsd } from "@waka/db/credits";
import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import { readRunway, readUsageBreakdown } from "../../lib/api/billing-usage";
import { isOrgAdminRole } from "../../lib/api/org-role";
import { usageRanges } from "../../lib/billing-model";
import { findCurrentSubscription } from "../../lib/billing/stripe";
import { formatCredits } from "../../lib/credits";
import { chatAudience, turnVerifiedInteractiveChat, verifiedInteractiveChat } from "../lib/chat-audience";
import { parseToolInput } from "../lib/tool-support";

// Match the Billing overview's grant snapshot. Top-ups and rollover must not offset the current allowance's usage.
async function periodSpent(orgId: string) {
  const { amountMicros, remainingMicros } = await readCreditPeriod(orgId);
  return amountMicros - remainingMicros;
}

const inputSchema = z.object({ range: z.enum(usageRanges).default("30d") }).strict();

const usageBalance = defineTool({
  description: "Read the current team credit balance, plan and usage for the requested date range. Only admins see team usage. " +
    "In shared rooms report only the requester's own usage or an admin-requested team summary. Never share private task titles. " +
    "`availableCredits` appears while unfinished jobs, such as a video, or scheduled posts hold part of the balance: it is all the team can spend now.",
  inputSchema,
  async execute(value, ctx) {
    const { range } = parseToolInput(inputSchema, value);
    const verified = await verifiedInteractiveChat(ctx.session, ctx.session.turn?.id, () => chatAudience(ctx.session.auth));
    if (!verified) throw new Error("Credit checks require a verified internal chat.");
    const { sharedRoom, ...member } = verified;
    const current = await db.query.member.findFirst({ where: member, columns: { role: true } });
    if (!current) throw new Error("A current team member is required.");
    if (!billingEnabled()) return { billingEnabled: false, message: "Workspace usage is unmetered and does not use credits." };

    const { organizationId: orgId, userId } = member;
    const actor = { organizationId: orgId, userId, role: current.role };
    const now = new Date();
    const [{ balance, available }, subscription] = await Promise.all([readAvailableCredits(orgId), findCurrentSubscription(orgId)]);
    const [usage, team] = await Promise.all([
      readUsageBreakdown(actor, range, subscription, { now, sharedRoom, source: "agent" }),
      isOrgAdminRole(current.role) ? Promise.all([
        readRunway(db, orgId, balance, now), periodSpent(orgId),
      ]) : null,
    ]);

    const usd = readCreditUsd();
    const spent = (micros: string | bigint) => formatCredits(micros, "en", usd, { grouping: false, rounding: "nearest" });
    const common = {
      billingEnabled: true,
      balanceCredits: formatCredits(balance, "en", usd, { grouping: false }),
      ...(available < balance && { availableCredits: formatCredits(available, "en", usd, { grouping: false }) }),
      plan: subscription && { name: subscription.plan, status: subscription.status, periodEnd: subscription.periodEnd?.toISOString() ?? null },
    };
    const summary = {
      range, effectiveRange: usage.effectiveRange, from: usage.from, to: usage.to,
      totalCredits: spent(usage.totals.totalMicros), turnCount: usage.totals.turnCount,
    };
    const byChannel = usage.byChannel.map(({ channel, totalMicros, turnCount }) => ({ channel, totalCredits: spent(totalMicros), turnCount }));
    const tasks = usage.scope === "team" ? usage.byTask.slice(0, 10) : usage.byTask;
    const byTask = tasks.map(({ title, totalMicros, runCount }) => ({ title, totalCredits: spent(totalMicros), runCount }));
    if (usage.scope === "self" || !team) return { ...common, selfUsage: { ...summary, byTask, byChannel } };

    const [runway, periodUsage] = team;
    return {
      ...common, periodSpentCredits: spent(periodUsage),
      dailyAverageCredits: spent(runway.dailyMicros), estimatedRunoutDate: runway.runOutAt,
      range: summary, byTask, byChannel,
      byMember: usage.byMember.slice(0, 10).map(({ name, totalMicros, turnCount }) => ({ name, totalCredits: spent(totalMicros), turnCount })),
    };
  },
});

export default defineDynamic(async ctx => {
  const chat = await turnVerifiedInteractiveChat(ctx);
  return chat ? { usage_balance: usageBalance } : null;
});
