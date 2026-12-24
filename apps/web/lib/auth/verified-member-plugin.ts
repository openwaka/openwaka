import { APIError, createAuthEndpoint, dispatchAuthEndpoint } from "better-auth/api";
import type { BetterAuthPlugin } from "better-auth";
import type { AuthContext } from "@better-auth/core";
import { z } from "zod";

import { REPLY_LANGUAGES } from "../team-settings";

const member = { userId: z.string(), organizationId: z.string() };

/**
 * Run Better Auth's own organization endpoint for a member the server verified without a browser session, such as an admin
 * who approved the change in chat. Roles, limits, hooks and email stay in Better Auth. The session exists only in this call,
 * so no sign-in is recorded and nothing can reuse it.
 */
async function dispatchAsMember(
  ctx: { context: AuthContext; headers?: Headers }, endpoint: "createInvitation" | "cancelInvitation" | "updateOrganization",
  { userId, organizationId }: { userId: string; organizationId: string }, body: Record<string, unknown>,
) {
  const user = await ctx.context.internalAdapter.findUserById(userId);
  const target = ctx.context.options.plugins?.find(plugin => plugin.id === "organization")?.endpoints?.[endpoint];
  if (!user || !target) throw new APIError("UNAUTHORIZED");
  const now = new Date();
  const session = { id: "", token: "", userId, createdAt: now, updatedAt: now, expiresAt: now };
  return dispatchAuthEndpoint(target, {
    body: { ...body, organizationId }, headers: ctx.headers, context: { ...ctx.context, session: { session, user } },
  });
}

/** Server-only: these endpoints have no path and trust their input. The caller must have verified the member. */
export function verifiedMemberPlugin() {
  return {
    id: "verified-member",
    endpoints: {
      inviteAsMember: createAuthEndpoint.serverOnly({
        method: "POST",
        requireHeaders: true,
        body: z.strictObject({ ...member, email: z.string(), role: z.literal("member"), resend: z.boolean().optional() }),
      }, async (ctx) => {
        const { email, role, resend } = ctx.body;
        const invitation = await dispatchAsMember(ctx, "createInvitation", ctx.body, { email, role, resend }) as { id: string };
        return ctx.json({ id: invitation.id });
      }),
      cancelInvitationAsMember: createAuthEndpoint.serverOnly({
        method: "POST",
        requireHeaders: true,
        body: z.strictObject({ ...member, invitationId: z.string() }),
      }, async (ctx) => {
        await dispatchAsMember(ctx, "cancelInvitation", ctx.body, { invitationId: ctx.body.invitationId });
        return { ok: true };
      }),
      updateOrganizationAsMember: createAuthEndpoint.serverOnly({
        method: "POST",
        requireHeaders: true,
        body: z.strictObject({
          ...member,
          data: z.strictObject({
            name: z.string().optional(), replyLanguage: z.enum(REPLY_LANGUAGES).nullable().optional(), timeZone: z.string().nullable().optional(),
            wakaName: z.string().nullable().optional(), logo: z.string().nullable().optional(),
          }),
        }),
      }, async (ctx) => {
        await dispatchAsMember(ctx, "updateOrganization", ctx.body, { data: ctx.body.data });
        return { ok: true };
      }),
    },
  } satisfies BetterAuthPlugin;
}
