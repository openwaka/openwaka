import { db, tables } from "@waka/db";
import { and, eq, ne } from "drizzle-orm";

import { captureProductEvent } from "../analytics/product-server";
import { isCloudBrowserOffered } from "../feature-flags";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";

/** `cloudBrowserEnabled` is missing when the installation does not offer the cloud browser to this team. */
export type TeamSettings = { coverOutOfOffice: boolean; cloudBrowserEnabled?: boolean; canManage: boolean };

export async function teamSettings({ organizationId, role }: OrgActor): Promise<TeamSettings | null> {
  const [org, cloudBrowser] = await Promise.all([
    db.query.organization.findFirst({ where: { id: organizationId }, columns: { coverOutOfOffice: true } }),
    cloudBrowserSwitch(organizationId),
  ]);
  return org ? { ...org, ...(cloudBrowser !== null && { cloudBrowserEnabled: cloudBrowser }), canManage: isOrgAdminRole(role) } : null;
}

/** The caller has checked that the actor is an admin. */
export async function setCoverOutOfOffice({ organizationId, userId, source }: OrgActor, enabled: boolean): Promise<void> {
  const { organization } = tables;
  const changed = await db.update(organization).set({ coverOutOfOffice: enabled })
    .where(and(eq(organization.id, organizationId), ne(organization.coverOutOfOffice, enabled))).returning({ id: organization.id });
  if (changed.length) captureProductEvent("waka_ooo_cover_toggled", { orgId: organizationId, userId, source }, { enabled });
}

/** The team's own switch for the cloud browser. Null when the installation does not offer it to this team. */
export async function cloudBrowserSwitch(organizationId: string): Promise<boolean | null> {
  if (!await isCloudBrowserOffered(organizationId)) return null;
  const org = await db.query.organization.findFirst({ where: { id: organizationId }, columns: { cloudBrowserEnabled: true } });
  return org?.cloudBrowserEnabled ?? null;
}

/** Whether Waka may use websites for this team now: installed in the build, offered by the operator and switched on by the team. */
export async function isCloudBrowserEnabled(organizationId: string): Promise<boolean> {
  return await cloudBrowserSwitch(organizationId) === true;
}

/** The caller has checked that the actor is an admin. False when the installation does not offer the browser. Saved sign-ins stay. */
export async function setCloudBrowserEnabled({ organizationId, userId, source }: OrgActor, enabled: boolean): Promise<boolean> {
  if (!await isCloudBrowserOffered(organizationId)) return false;
  const { organization } = tables;
  const changed = await db.update(organization).set({ cloudBrowserEnabled: enabled })
    .where(and(eq(organization.id, organizationId), ne(organization.cloudBrowserEnabled, enabled))).returning({ id: organization.id });
  if (changed.length) captureProductEvent("waka_cloud_browser_toggled", { orgId: organizationId, userId, source }, { enabled });
  return true;
}
