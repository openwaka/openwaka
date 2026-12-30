import { confirmedDepartment, db, NO_DEPARTMENT, tables } from "@waka/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { captureProductEvent } from "../analytics/product-server";
import { isDepartment, type Department } from "../departments";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";

const patch = z.strictObject({ department: z.custom<Department>(isDepartment).nullable() });
const confirmation = z.strictObject({
  department: z.custom<Exclude<Department, typeof NO_DEPARTMENT>>((value) => isDepartment(value) && value !== NO_DEPARTMENT),
  confirmed: z.boolean(),
});

type Row = { department: string | null; confirmedDepartment: string | null };
/** `departmentWaiting`: an admin has not confirmed it yet, so it opens no accounts. Never true for none or "other", which open none anyway. */
export type MemberDepartment = { department: string | null; departmentWaiting: boolean };

export function memberDepartment(row: Row): MemberDepartment {
  const { department } = row;
  return { department, departmentWaiting: department !== null && department !== NO_DEPARTMENT && confirmedDepartment(row) === null };
}

const COLUMNS = { department: true, confirmedDepartment: true } as const;
const RETURNED = { department: tables.member.department, confirmedDepartment: tables.member.confirmedDepartment };

/** Only the caller's membership is read, including for admins. */
export async function readMemberDepartment({ organizationId, userId }: OrgActor): Promise<MemberDepartment | null> {
  const row = await db.query.member.findFirst({ where: { organizationId, userId }, columns: COLUMNS });
  return row ? memberDepartment(row) : null;
}

/**
 * The one place that saves a member's own department: Profile, private chat and the tools page of a Slack invitation share
 * its validation, membership scoping and committed-save event. A new department waits for an admin before it opens
 * accounts, also when the member had it before. An admin's own choice counts as confirmed, as they could confirm it
 * themselves. The role comes from the row being saved, not from the caller.
 */
export async function saveMemberDepartment({ organizationId, userId, source }: OrgActor, body: unknown) {
  const parsed = patch.safeParse(body);
  if (!parsed.success) return { ok: false as const, status: 400, error: "invalid_request" };
  const { department } = parsed.data, { member } = tables;
  const [saved] = await db.update(member).set({ department, confirmedDepartment: sql`CASE
      WHEN ${member.role} = 'admin' THEN ${department}::text
      WHEN ${member.department} = ${department}::text THEN ${member.confirmedDepartment} END` })
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
    .returning(RETURNED);
  if (!saved) return { ok: false as const, status: 404, error: "not_found" };
  captureProductEvent("waka_preference_changed", { orgId: organizationId, userId, source }, {
    scope: "member", setting_class: "department", action: saved.department === null ? "remove" : "set",
  });
  return { ok: true as const, ...memberDepartment(saved) };
}

/**
 * An admin confirms the department a member of their team chose, or takes that back. `department` is the one the admin
 * saw: when the member has changed it since, nothing is saved, so nobody is confirmed in a department unseen.
 */
export async function confirmMemberDepartment({ organizationId, userId, role }: OrgActor, memberId: string, body: unknown) {
  if (!isOrgAdminRole(role)) return { ok: false as const, status: 403, error: "forbidden_role" };
  const parsed = confirmation.safeParse(body);
  if (!parsed.success) return { ok: false as const, status: 400, error: "invalid_request" };
  const { department, confirmed } = parsed.data, { member } = tables;
  const mine = and(eq(member.organizationId, organizationId), eq(member.id, memberId));
  const [saved] = await db.update(member).set({ confirmedDepartment: confirmed ? department : null })
    .where(and(mine, eq(member.department, department))).returning(RETURNED);
  if (!saved) {
    return await db.$count(member, mine) ? { ok: false as const, status: 409, error: "conflict" } : { ok: false as const, status: 404, error: "not_found" };
  }
  captureProductEvent("waka_preference_changed", { orgId: organizationId, userId }, {
    scope: "member", setting_class: "departmentConfirmation", action: confirmed ? "set" : "remove",
  });
  return { ok: true as const, ...memberDepartment(saved) };
}
