import { db, tables } from "@waka/db";
import { and, eq, ne } from "drizzle-orm";

import { captureProductEvent } from "../analytics/product-server";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";

export type TeamSettings = { coverOutOfOffice: boolean; canManage: boolean };

export async function teamSettings({ organizationId, role }: OrgActor): Promise<TeamSettings | null> {
  const org = await db.query.organization.findFirst({ where: { id: organizationId }, columns: { coverOutOfOffice: true } });
  return org ? { ...org, canManage: isOrgAdminRole(role) } : null;
}

/** The caller has checked that the actor is an admin. */
export async function setCoverOutOfOffice({ organizationId, userId, source }: OrgActor, enabled: boolean): Promise<void> {
  const { organization } = tables;
  const changed = await db.update(organization).set({ coverOutOfOffice: enabled })
    .where(and(eq(organization.id, organizationId), ne(organization.coverOutOfOffice, enabled))).returning({ id: organization.id });
  if (changed.length) captureProductEvent("waka_ooo_cover_toggled", { orgId: organizationId, userId, source }, { enabled });
}
