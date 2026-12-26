import { db, tables, type Database } from "@waka/db";
import { and, eq, ne } from "drizzle-orm";

import { captureProductEvent } from "../analytics/product-server";
import { isApprovalMode, type ApprovalMode } from "../approval-mode";
import { isCloudBrowserOffered } from "../feature-flags";
import { usesModelEndpoint } from "../model-endpoint";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";

/** `cloudBrowserEnabled` and `nextStepSuggestions` are missing when the installation does not offer them to this team. */
export type TeamSettings = {
  coverOutOfOffice: boolean; approvalMode: ApprovalMode; nextStepSuggestions?: boolean; cloudBrowserEnabled?: boolean; canManage: boolean;
};

function parseMetadata(metadata: string | null): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(metadata || "{}");
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** The mode is one key of the organization's metadata. Without a valid one the team never chose, or went back to Standard. */
export function approvalModeOf(metadata: string | null): ApprovalMode {
  const { approvalMode } = parseMetadata(metadata);
  return isApprovalMode(approvalMode) ? approvalMode : "standard";
}

export async function readApprovalMode(organizationId: string, tx: Database = db): Promise<ApprovalMode> {
  const org = await tx.query.organization.findFirst({ where: { id: organizationId }, columns: { metadata: true } });
  if (!org) throw new Error("The team was not found.");
  return approvalModeOf(org.metadata);
}

/** Suggested next messages in web chat are on until an admin turns them off, which is one key of the organization's metadata. */
const nextStepSuggestionsOf = (metadata: string | null) => parseMetadata(metadata).nextStepSuggestions !== false;

/** Whether web chat may write a suggestion at this team's expense now. */
export async function isNextStepEnabled(organizationId: string): Promise<boolean> {
  if (usesModelEndpoint(process.env)) return false;
  const org = await db.query.organization.findFirst({ where: { id: organizationId }, columns: { metadata: true } });
  return org !== undefined && nextStepSuggestionsOf(org.metadata);
}

export async function teamSettings({ organizationId, role }: OrgActor): Promise<TeamSettings | null> {
  const [org, cloudBrowser] = await Promise.all([
    db.query.organization.findFirst({ where: { id: organizationId }, columns: { coverOutOfOffice: true, metadata: true } }),
    cloudBrowserSwitch(organizationId),
  ]);
  return org ? {
    coverOutOfOffice: org.coverOutOfOffice, approvalMode: approvalModeOf(org.metadata),
    ...(!usesModelEndpoint(process.env) && { nextStepSuggestions: nextStepSuggestionsOf(org.metadata) }),
    ...(cloudBrowser !== null && { cloudBrowserEnabled: cloudBrowser }), canManage: isOrgAdminRole(role),
  } : null;
}

/** Changes keys of the organization's metadata and keeps the others. JSON leaves out an undefined key. False when `isSet` finds nothing to change. */
async function changeMetadata(organizationId: string, isSet: (metadata: string | null) => boolean, keys: Record<string, unknown>): Promise<boolean> {
  const { organization } = tables;
  return db.transaction(async tx => {
    const [org] = await tx.select({ metadata: organization.metadata }).from(organization).where(eq(organization.id, organizationId)).for("update");
    if (!org || isSet(org.metadata)) return false;
    await tx.update(organization).set({ metadata: JSON.stringify({ ...parseMetadata(org.metadata), ...keys }) }).where(eq(organization.id, organizationId));
    return true;
  });
}

/** The caller has checked that the actor is an admin. False when the installation has no suggestions. */
export async function setNextStepSuggestions({ organizationId, userId, source }: OrgActor, enabled: boolean): Promise<boolean> {
  if (usesModelEndpoint(process.env)) return false;
  const changed = await changeMetadata(organizationId, metadata => nextStepSuggestionsOf(metadata) === enabled, { nextStepSuggestions: enabled ? undefined : false });
  if (changed) captureProductEvent("waka_next_step_toggled", { orgId: organizationId, userId, source }, { enabled });
  return true;
}

/** The caller has checked that the actor is an admin. */
export async function setApprovalMode({ organizationId, userId, source }: OrgActor, mode: ApprovalMode): Promise<void> {
  // Standard removes the stored mode.
  const changed = await changeMetadata(organizationId, metadata => approvalModeOf(metadata) === mode, { approvalMode: mode === "standard" ? undefined : mode });
  if (changed) captureProductEvent("waka_approval_mode_changed", { orgId: organizationId, userId, source }, { mode });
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
