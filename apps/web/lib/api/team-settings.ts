import { db, tables, type Database } from "@waka/db";
import { and, eq, ne } from "drizzle-orm";

import { captureProductEvent } from "../analytics/product-server";
import { isApprovalMode, type ApprovalMode } from "../approval-mode";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";

export type TeamSettings = { coverOutOfOffice: boolean; approvalMode: ApprovalMode; canManage: boolean };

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

export async function teamSettings({ organizationId, role }: OrgActor): Promise<TeamSettings | null> {
  const org = await db.query.organization.findFirst({ where: { id: organizationId }, columns: { coverOutOfOffice: true, metadata: true } });
  return org ? { coverOutOfOffice: org.coverOutOfOffice, approvalMode: approvalModeOf(org.metadata), canManage: isOrgAdminRole(role) } : null;
}

/** The caller has checked that the actor is an admin. */
export async function setApprovalMode({ organizationId, userId, source }: OrgActor, mode: ApprovalMode): Promise<void> {
  const { organization } = tables;
  const changed = await db.transaction(async tx => {
    const [org] = await tx.select({ metadata: organization.metadata }).from(organization).where(eq(organization.id, organizationId)).for("update");
    if (!org || approvalModeOf(org.metadata) === mode) return false;
    // JSON leaves out an undefined key, so Standard removes the stored mode.
    const metadata = JSON.stringify({ ...parseMetadata(org.metadata), approvalMode: mode === "standard" ? undefined : mode });
    await tx.update(organization).set({ metadata }).where(eq(organization.id, organizationId));
    return true;
  });
  if (changed) captureProductEvent("waka_approval_mode_changed", { orgId: organizationId, userId, source }, { mode });
}

/** The caller has checked that the actor is an admin. */
export async function setCoverOutOfOffice({ organizationId, userId, source }: OrgActor, enabled: boolean): Promise<void> {
  const { organization } = tables;
  const changed = await db.update(organization).set({ coverOutOfOffice: enabled })
    .where(and(eq(organization.id, organizationId), ne(organization.coverOutOfOffice, enabled))).returning({ id: organization.id });
  if (changed.length) captureProductEvent("waka_ooo_cover_toggled", { orgId: organizationId, userId, source }, { enabled });
}
