import { db, listConnectionAccounts, readConnectionToolPolicy, type ConnectionAccount } from "@waka/db";

import { managesTeamAccount } from "../../lib/api/org-role";
import { consentKind, matchesConsent } from "./scheduled-consent";
import { taskConsents, type TaskConsent } from "./scheduled-consent-store";
import { liveScheduledTask } from "./scheduled-task-row";
import type { MemberAuth } from "./tool-support";

/** The live task behind an ordinary scheduled run. Goals, event handlers and requests in Google comments have none. */
async function consentingTask(auth: MemberAuth) {
  const attrs = auth.current?.attributes;
  if (!attrs?.scheduledOccurrenceId || attrs.goalId || attrs.eventRunId) return null;
  const task = await liveScheduledTask(auth);
  if (!task || task.capMicros !== null) return null;
  return task.status === "active" || (task.status === "completed" && task.kind === "once") ? task : null;
}

/** The person who approved must still be able to use this account themselves, with the grant they saw. */
async function approverMayUse(consent: TaskConsent, organizationId: string, account: ConnectionAccount, actionIds: string[]) {
  const userId = consent.approvedByUserId;
  const member = await db.query.member.findFirst({ where: { organizationId, userId }, columns: { role: true } });
  if (!member) return false;
  const [own] = await listConnectionAccounts(organizationId, account.provider, userId, account.id);
  if (own?.status !== "active" || own.connectedAccountId !== consent.connectedAccountId) return false;
  // Someone who manages the account can ask for every use of a tool. Only another manager can approve past that.
  if (await readConnectionToolPolicy(account.id, actionIds) !== "ask") return true;
  return own.scope === "personal" ? own.isOwner : managesTeamAccount({ userId, role: member.role }, own);
}

/**
 * Whether the task's card already approved this call. Everything is read again for each call, so an edit, a cancellation,
 * a reconnect or a lost membership counts at once.
 */
export async function approvedForTask(auth: MemberAuth, { action, actionId, rawId, input, account }: {
  action: Record<string, unknown>; actionId: string; rawId: string; input: Record<string, unknown>; account: ConnectionAccount | null;
}) {
  if (account?.status !== "active") return false;
  const task = await consentingTask(auth);
  if (!task || (task.visibility === "org" && account.scope !== "team")) return false;
  const kind = consentKind(action, actionId, input);
  if (!kind) return false;
  for (const consent of await taskConsents.read(task.id)) {
    if (consent.connectionId !== account.id || consent.connectedAccountId !== account.connectedAccountId || consent.actionId !== actionId) continue;
    // A personal task runs with its creator's accounts, so nobody else can approve for it.
    if (task.visibility === "personal" && consent.approvedByUserId !== task.createdByUserId) continue;
    if (matchesConsent(kind, action, actionId, consent, input) && await approverMayUse(consent, task.organizationId, account, [actionId, rawId])) return true;
  }
  return false;
}

/** Approved actions as `schedule_task` and `update_scheduled_task` take them. One whose account is gone is left out. */
async function asProposals(consents: TaskConsent[]) {
  if (!consents.length) return [];
  const rows = await db.query.connection.findMany({
    where: { id: { in: consents.map(consent => consent.connectionId) } }, columns: { id: true, accountLabel: true, ownerMemberId: true },
  });
  return consents.flatMap(({ connectionId, actionId, fixed, variable }) => {
    const row = rows.find(({ id }) => id === connectionId);
    return row?.accountLabel ? [{ actionId, account: row.accountLabel, scope: row.ownerMemberId ? "personal" as const : "team" as const, fixed, variable }] : [];
  });
}

/** The approved actions of listed tasks, by task. The caller has checked who may see these tasks. */
export async function approvedActionsOf(reminderIds: string[]) {
  const held = await taskConsents.list(reminderIds);
  return new Map(await Promise.all([...held].map(async ([id, consents]) => [id, await asProposals(consents)] as const)));
}

/** Tells a run what its task may do without asking. A call counts only with exactly these fixed inputs, so it has to know them. */
export async function approvedActionsNote(reminderId: string) {
  const actions = await asProposals(await taskConsents.read(reminderId));
  return actions.length ? ` These actions are already approved for this task. Run them with connector_execute_action when the instruction calls for them, with exactly the fixed inputs and no other inputs than the variable ones you fill in: ${JSON.stringify(actions)}.` : "";
}
