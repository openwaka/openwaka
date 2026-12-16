import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";

import { startDiscordLinkOAuth } from "@/lib/api/discord-oauth";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { clearDiscordReviews } from "@/lib/discord-connection";
import { isDiscordChannelEnabled } from "@/lib/feature-flags";

type Params = { params: Promise<{ orgId: string }> };

export async function GET(request: Request, { params }: Params) {
  return startDiscordLinkOAuth(request, (await params).orgId);
}

export async function DELETE(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!ctx.actor.memberId || !await isDiscordChannelEnabled({ team: { id: orgId } })) return json({ error: "not_found" }, 404);
  await db.delete(tables.discordBinding).where(eq(tables.discordBinding.memberId, ctx.actor.memberId));
  await clearDiscordReviews(orgId, ctx.actor.userId);
  return json({ memberLinked: false, memberDiscordUsername: null });
}
