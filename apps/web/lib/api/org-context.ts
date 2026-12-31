import { db } from "@waka/db";

import { resolveActiveOrganizationId, resolveRequestUserId } from "../auth/session-user";
import { isOrgAdminRole } from "./org-role";

export type OrgActor = {
  organizationId: string;
  userId: string;
  /** From member.id. Populated by requireOrgMember; optional for directly constructed actors. */
  memberId?: string;
  /** From member.role. Optional for data functions called with a directly constructed actor. */
  role?: string;
  /** Set when the member acts through chat, so product events name the right source. Pages leave it unset. */
  source?: "agent";
};

/** Resolve the current membership ID and role for an OrgActor. */
export async function resolveActorMember(actor: OrgActor): Promise<{ id: string; role: string } | null> {
  if (actor.memberId && actor.role) return { id: actor.memberId, role: actor.role };
  return db.query.member.findFirst({
    where: { organizationId: actor.organizationId, userId: actor.userId },
    columns: { id: true, role: true },
  }).then((row) => row ?? null);
}

export type OrgContextResult =
  | { ok: true; actor: OrgActor }
  | { ok: false; status: number; error: string };

/**
 * Resolve the caller for org-scoped APIs from the Better Auth session cookie,
 * then verify membership against `orgId` in the path.
 * `x-waka-user-id` is only honoured in non-production with WAKA_DEV_HEADER_AUTH=1.
 * Never trust a client-supplied org header over the path param.
 */
export async function requireOrgMember(
  request: Request,
  orgIdFromPath: string,
): Promise<OrgContextResult> {
  if (!orgIdFromPath || orgIdFromPath.length < 8) {
    return { ok: false, status: 400, error: "invalid_org" };
  }

  const userId = (await resolveRequestUserId(request)) ?? "";
  if (!userId) {
    return { ok: false, status: 401, error: "unauthorized" };
  }

  const member = await db.query.member
    .findFirst({
      where: { organizationId: orgIdFromPath, userId },
      columns: { id: true, organizationId: true, userId: true, role: true },
    })
    .then((row) => row ?? null);
  if (!member) {
    // Do not leak whether the org exists
    return { ok: false, status: 404, error: "not_found" };
  }

  return {
    ok: true,
    actor: {
      organizationId: member.organizationId,
      userId: member.userId,
      memberId: member.id,
      role: member.role,
    },
  };
}

/**
 * Team-wide configuration changes, including channels and connector registrations.
 * Return 403 forbidden_role for regular members and 404 for nonmembers to avoid revealing whether the team exists.
 */
export async function requireOrgAdmin(
  request: Request,
  orgIdFromPath: string,
): Promise<OrgContextResult> {
  const ctx = await requireOrgMember(request, orgIdFromPath);
  if (!ctx.ok) return ctx;
  if (!isOrgAdminRole(ctx.actor.role)) {
    return { ok: false, status: 403, error: "forbidden_role" };
  }
  return ctx;
}

/** A member in the team they have open, or else in the first one they joined. Null without a team. */
export async function findCurrentMember(userId: string, activeOrganizationId: string | null) {
  const teams = await db.query.member.findMany({
    where: { userId },
    orderBy: { createdAt: "asc", organizationId: "asc" },
    columns: { id: true, organizationId: true, role: true },
    with: { organization: { columns: { name: true } }, user: { columns: { name: true } } },
  });
  const row = teams.find(({ organizationId }) => organizationId === activeOrganizationId) ?? teams[0];
  return row ? { organizationId: row.organizationId, userId, memberId: row.id, role: row.role, name: row.user.name, orgName: row.organization.name } : null;
}

/** The signed-in member. Null when signed out or without a team. */
export async function currentMember(request: Request) {
  const userId = await resolveRequestUserId(request);
  return userId ? findCurrentMember(userId, await resolveActiveOrganizationId(request)) : null;
}

/** Where a member starts a connection. The native client marks its requests with `?from=app`. */
export type ConnectEntry = "console" | "app";

export function connectEntry(request: Request): ConnectEntry {
  return new URL(request.url).searchParams.get("from") === "app" ? "app" : "console";
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
