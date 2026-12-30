import { db, listConnectionAccounts, readConnectionToolPolicy, type ConnectionAccount } from "@waka/db";

import { managesTeamAccount } from "../../lib/api/org-role";
import { connectorNeedsApproval } from "./connector-approval";
import { consentRule, matchesConsent } from "./scheduled-consent";
import { listTaskConsents, readTaskConsents, type TaskConsent } from "./scheduled-consent-store";
import { liveScheduledTask } from "./scheduled-task-row";
import type { MemberAuth } from "./tool-support";

/** The live task behind an ordinary scheduled run. Goals, event handlers and requests in Google comments have none. */
export async function consentingTask(auth: MemberAuth) {
  const attrs = auth.current?.attributes;
  if (!attrs?.scheduledOccurrenceId || attrs.goalId || attrs.eventRunId) return null;
  const task = await liveScheduledTask(auth);
  if (!task || task.capMicros !== null) return null;
  // The occurrence has already started. Pausing a recurring task only prevents future runs.
  return task.status === "active" || (task.kind === "once" ? task.status === "completed" : task.status === "paused") ? task : null;
}

type ConsentingTask = { organizationId: string; visibility: string };

/**
 * The person who approved must still be able to use this account themselves, with the grant they saw. A team task runs
 * with team accounts only, so an account that became personal no longer counts for it.
 */
export async function approverMayUse(consent: TaskConsent, { organizationId, visibility }: ConsentingTask, account: ConnectionAccount, actionIds: string[]) {
  const userId = consent.approvedByUserId;
  const member = await db.query.member.findFirst({ where: { organizationId, userId }, columns: { role: true } });
  if (!member) return false;
  const [own] = await listConnectionAccounts(organizationId, account.provider, userId, account.id);
  if (own?.status !== "active" || own.connectedAccountId !== consent.connectedAccountId) return false;
  if (visibility === "org" && own.scope !== "team") return false;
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
  if (!task) return false;
  for (const consent of await readTaskConsents(task.id)) {
    if (consent.connectionId !== account.id || consent.connectedAccountId !== account.connectedAccountId || consent.actionId !== actionId) continue;
    // A personal task runs with its creator's accounts, so nobody else can approve for it.
    if (task.visibility === "personal" && consent.approvedByUserId !== task.createdByUserId) continue;
    if (matchesConsent(action, actionId, consent, input) && await approverMayUse(consent, task, account, [actionId, rawId])) return true;
  }
  return false;
}

/**
 * What a run does with an approved step now. "automatic" means that its tool runs without asking, so the run takes the
 * step with or without the approval. `action` is its catalog entry, null when the catalog did not answer.
 */
export async function consentState(consent: TaskConsent, task: ConsentingTask, account: ConnectionAccount | undefined, action: Record<string, unknown> | null) {
  const { actionId, fixed, variable } = consent;
  if (account?.status !== "active" || (task.visibility === "org" && account.scope !== "team")) return "ended";
  // As on the card, an input that a run fills in counts as given.
  const input = { ...fixed, ...Object.fromEntries(variable.map(name => [name, "all"])) };
  const mode = await readConnectionToolPolicy(account.id, actionId)
    ?? (action && typeof action.operationType === "string" && !connectorNeedsApproval(action, actionId, input) ? "auto" : "ask");
  if (mode !== "ask") return mode === "auto" ? "automatic" : "ended";
  return consentRule(actionId) && await approverMayUse(consent, task, account, [actionId]) ? "approved" : "ended";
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

/** The approved actions of listed tasks that count now, by task. The caller has checked who may see these tasks. */
export async function approvedActionsOf(reminderIds: string[]) {
  const held = await listTaskConsents(reminderIds);
  return new Map(await Promise.all([...held].map(async ([id, consents]) => [id, await asProposals(consents)] as const)));
}

/** Tells a run what its task may do without asking. A call counts only with exactly these fixed inputs, so it has to know them. */
export async function approvedActionsNote(reminderId: string) {
  return approvedActionsText(await asProposals(await readTaskConsents(reminderId)));
}

export function approvedActionsText(actions: object[]) {
  return actions.length ? ` These actions are already approved for this task. Run them with integration_execute when the instruction calls for them, with exactly the fixed inputs and no other inputs than the variable ones you fill in: ${JSON.stringify(actions)}.` : "";
}
