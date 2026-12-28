import { db, tables } from "@waka/db";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { captureProductEvent } from "../analytics/product-server";
import { isDepartment, type Department } from "../departments";
import type { OrgActor } from "./org-context";

const patch = z.strictObject({ department: z.custom<Department>(isDepartment).nullable() });

/** Only the caller's membership is read, including for admins. */
export async function readMemberDepartment({ organizationId, userId }: OrgActor) {
  return await db.query.member.findFirst({ where: { organizationId, userId }, columns: { department: true } }) ?? null;
}

/** Profile and private chat share validation, membership scoping and the committed-save event. */
export async function saveMemberDepartment({ organizationId, userId, source }: OrgActor, body: unknown) {
  const parsed = patch.safeParse(body);
  if (!parsed.success) return { ok: false as const, status: 400, error: "invalid_request" };
  const [saved] = await db.update(tables.member).set(parsed.data)
    .where(and(eq(tables.member.organizationId, organizationId), eq(tables.member.userId, userId)))
    .returning({ department: tables.member.department });
  if (!saved) return { ok: false as const, status: 404, error: "not_found" };
  captureProductEvent("waka_preference_changed", { orgId: organizationId, userId, source }, {
    scope: "member", setting_class: "department", action: saved.department === null ? "remove" : "set",
  });
  return { ok: true as const, ...saved };
}
