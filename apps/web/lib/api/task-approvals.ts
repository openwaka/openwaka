import { db, listConnectionAccounts, readConnectionToolPolicy } from "@waka/db";
import { assertLockedReminderUpdateAllowed, LockedReminderUpdateRejection, visibleReminderWhere } from "@waka/db/reminder-management";

import { consentRule } from "../../agent/lib/scheduled-consent";
import { consentLines } from "../../agent/lib/scheduled-consent-copy";
import { approverMayUse } from "../../agent/lib/scheduled-consent-run";
import { removeTaskConsent } from "../../agent/lib/scheduled-consent-store";
import type { Locale } from "../locale";
import { editTrackedReminder } from "../reminder-analytics";
import { connectorToolCatalog } from "./connector-tools";
import type { OrgActor } from "./org-context";

export type TaskApproval = {
  id: string;
  /** App, action and account, as the card named them. */
  title: string;
  /** Each fixed input, then what a run fills in. */
  details: string[];
  approvedBy: string | null;
  approvedAt: string;
  /** False when a run no longer accepts it, for example after the account was connected again. */
  counts: boolean;
};

const visibleTask = (actor: OrgActor, reminderId: string) => db.query.reminder.findFirst({
  where: { ...visibleReminderWhere(actor), id: reminderId }, columns: { id: true }, with: { chat: { columns: { platform: true } } },
});

/** What a task's runs may do without asking, for whoever can read its instruction. Null when the task is not visible. */
export async function listTaskApprovals(actor: OrgActor, reminderId: string, locale: Locale): Promise<TaskApproval[] | null> {
  if (!await visibleTask(actor, reminderId)) return null;
  const { organizationId } = actor;
  const consents = await db.query.reminderToolConsent.findMany({ where: { organizationId, reminderId }, orderBy: { approvedAt: "asc", id: "asc" } });
  const [connections, people] = consents.length ? await Promise.all([
    db.query.connection.findMany({ where: { organizationId, id: { in: consents.map(consent => consent.connectionId) } }, columns: { id: true, provider: true, accountLabel: true, ownerMemberId: true } }),
    db.query.user.findMany({ where: { id: { in: consents.map(consent => consent.approvedByUserId) } }, columns: { id: true, name: true } }),
  ]) : [[], []];
  return Promise.all(consents.map(async consent => {
    const row = connections.find(({ id }) => id === consent.connectionId)!;
    const [account] = await listConnectionAccounts(organizationId, row.provider, consent.approvedByUserId, row.id);
    // Only these are named after the service's own tool. The page still opens when the catalog does not answer.
    const action = consentRule(consent.actionId)?.kind === "change"
      ? (await connectorToolCatalog(row.provider, AbortSignal.timeout(5_000)).catch(() => null))?.get(consent.actionId) : undefined;
    const [title, ...details] = consentLines({
      ...consent, action: action ?? {},
      account: account ?? { provider: row.provider, label: row.accountLabel ?? "", scope: row.ownerMemberId ? "personal" : "team", sharedBy: null },
    }, locale, "console");
    return {
      id: consent.id, title: title!, details, approvedAt: consent.approvedAt.toISOString(),
      approvedBy: people.find(({ id }) => id === consent.approvedByUserId)?.name ?? null,
      counts: !!account && consentRule(consent.actionId) !== null && await readConnectionToolPolicy(account.id, consent.actionId) !== "off"
        && await approverMayUse(consent, organizationId, account, [consent.actionId]),
    };
  }));
}

/** Takes one approval away. Its runs then skip that step. Only the task's creator or an admin. */
export async function revokeTaskApproval(actor: OrgActor, reminderId: string, approvalId: string) {
  const task = await visibleTask(actor, reminderId);
  if (!task) return "not_found";
  let removed = false;
  try {
    await editTrackedReminder(actor, "web", task.chat?.platform ?? "whatsapp", reminderId, {}, new Date(), async (locked, tx) => {
      await assertLockedReminderUpdateAllowed(tx, actor, locked, { actions: [] });
      removed = await removeTaskConsent(reminderId, approvalId, tx);
    });
  } catch (error) {
    if (error instanceof LockedReminderUpdateRejection) return error.code === "forbidden" ? "forbidden" : "not_found";
    throw error;
  }
  return removed ? "revoked" : "not_found";
}
