import {
  addWorkspaceInboxSender, ensureWorkspaceInbox, listWorkspaceInboxSenders, normalizeInboxSender,
  removeWorkspaceInboxSender,
} from "@waka/db";

import { captureProductEvent } from "../analytics/product-server";
import { isOrgAdminRole } from "./org-role";
import type { OrgActor } from "./org-context";

export function inboxDomain() {
  const domain = normalizeInboxSender(process.env.WAKA_INBOUND_EMAIL_DOMAIN);
  return domain?.kind === "domain" && domain.pattern.length <= 189 ? domain.pattern : null;
}

export async function workspaceInboxStatus(actor: OrgActor) {
  const domain = inboxDomain();
  const inbox = domain ? await ensureWorkspaceInbox(actor.organizationId) : null;
  const localPart = inbox?.enabled ? inbox.localPart : null;
  return {
    configured: Boolean(localPart && process.env.WAKA_INBOUND_EMAIL_WEBHOOK_SECRET?.trim()),
    address: localPart ? `${localPart}@${domain}` : null, localPart, domain,
    canManage: isOrgAdminRole(actor.role),
    senders: await listWorkspaceInboxSenders(actor.organizationId),
  };
}

type Change = { action: "add"; rule: NonNullable<ReturnType<typeof normalizeInboxSender>> }
  | { action: "remove"; target: { senderId: string } | { pattern: string } };

export async function changeInboxSender(actor: OrgActor, change: Change, source: "agent" | "web") {
  if (!isOrgAdminRole(actor.role)) throw new Error("Only a team admin can manage inbox senders.");
  const { organizationId, userId } = actor;
  const row = change.action === "add"
    ? await addWorkspaceInboxSender({ organizationId, addedByUserId: userId, ...change.rule })
    : await removeWorkspaceInboxSender({ organizationId, ...change.target });
  if (row) captureProductEvent("waka_inbox_sender_changed", {
    orgId: organizationId, userId, source, key: change.action + ":" + row.id,
  }, { action: change.action, kind: row.kind });
  return { changed: Boolean(row), senders: await listWorkspaceInboxSenders(organizationId) };
}
