import { db } from "@waka/db";
import { z } from "zod";

import { listEmailMemberOrgs, readDefaultEmailOrg, saveDefaultEmailOrg } from "@/agent/lib/email-auth";
import { listHeldEmails } from "@/agent/lib/email-confirmation";
import { json, requireOrgMember, type OrgActor } from "@/lib/api/org-context";
import { emailChannelConfigured, emailEnabledForOrg, readEmailChannelSettings } from "@/lib/email-channel-config";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

async function status({ userId, organizationId }: OrgActor) {
  const [account, defaultOrgId, eligibleOrgs] = await Promise.all([
    db.query.user.findFirst({ where: { id: userId }, columns: { email: true, emailVerified: true } }),
    readDefaultEmailOrg(userId), listEmailMemberOrgs(userId),
  ]);
  if (!account) return json({ error: "not_found" }, 404);
  return json({
    configured: emailChannelConfigured(), enabled: eligibleOrgs.some(org => org.orgId === organizationId),
    address: readEmailChannelSettings()?.fromAddress ?? null, senderEmail: account.email.toLowerCase(),
    pending: account.emailVerified ? await listHeldEmails(userId, organizationId, account.email) : [],
    emailVerified: account.emailVerified, defaultOrgId, eligibleOrgs,
  });
}

export async function GET(request: Request, { params }: Params) {
  const ctx = await requireOrgMember(request, (await params).orgId);
  return ctx.ok ? status(ctx.actor) : json({ error: ctx.error }, ctx.status);
}

export async function PUT(request: Request, { params }: Params) {
  const ctx = await requireOrgMember(request, (await params).orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const body = z.object({ defaultOrgId: z.string().min(1) }).safeParse(await request.json().catch(() => null));
  if (!body.success) return json({ error: "invalid_default_org" }, 400);
  const { defaultOrgId } = body.data;
  const { userId } = ctx.actor;
  const member = await db.query.member.findFirst({ where: { organizationId: defaultOrgId, userId }, columns: { id: true } });
  if (!member || !await emailEnabledForOrg(defaultOrgId)) return json({ error: "not_found" }, 404);
  await saveDefaultEmailOrg(userId, defaultOrgId);
  return status(ctx.actor);
}
