import { createHash } from "node:crypto";
import { db, tables, type ConnectionAccount } from "@waka/db";
import { assertLockedReminderUpdateAllowed } from "@waka/db/reminder-management";
import { eq } from "drizzle-orm";
import { defineState, type SessionAuthContext } from "eve/context";

import { readApprovalMode } from "../../lib/api/team-settings";
import { approveConnectorTarget, pendingActionPin, type AskedStep } from "../../lib/connector-approval-target";
import type { Locale } from "../../lib/locale";
import { editTrackedReminder } from "../../lib/reminder-analytics";
import { claimStep, creator, releaseStep, type StepChoice } from "./scheduled-budget";
import { consentProblem, consentRule, matchesConsent, MAX_TASK_ACTIONS, type ConsentFields } from "./scheduled-consent";
import { approverMayUse, consentingTask, countsAheadOfTime } from "./scheduled-consent-run";
import { addTaskConsent, readTaskConsents } from "./scheduled-consent-store";
import { canAskToContinue } from "./scheduled-wrap-up";
import type { MemberAuth } from "./tool-support";
import { STEP_ANSWERS, stepDecision } from "./step-answers";

/** One run never sends more cards than this, whatever the person answers. */
const MAX_CARDS = 5;

/**
 * What this run has asked so far. A conversation keeps its session, so the state names its run. The hook writes it when a
 * card opens and when it is answered.
 */
type RunAsks = { occurrenceId: string; asked: number; declined: string[]; over: boolean };
const runAsks = defineState<RunAsks | null>("waka.scheduledAsks", () => null);

function asksOf(occurrenceId: string): RunAsks {
  const asks = runAsks.get();
  return asks?.occurrenceId === occurrenceId ? asks : { occurrenceId, asked: 0, declined: [], over: false };
}

/** Counts a card that opened. */
export function countAsk(occurrenceId: string) {
  const asks = asksOf(occurrenceId);
  runAsks.update(() => ({ ...asks, asked: asks.asked + 1 }));
}

/** "Don't allow" ends asking for that action on that account. Silence, a lost card or another message ends it for the run. */
export function recordAnswer(occurrenceId: string, step: string, text: unknown) {
  if (stepDecision(text) === "accepted") return;
  const asks = asksOf(occurrenceId);
  runAsks.update(() => text === STEP_ANSWERS["dont-allow"] ? { ...asks, declined: [...asks.declined, step] } : { ...asks, over: true });
}

type Session = { id: string; parent?: unknown; auth: MemberAuth };
type Call = { callId: string; action: Record<string, unknown>; actionId: string; rawId: string; input: Record<string, unknown>; account: ConnectionAccount };

const digest = (task: { instruction: string; visibility: string }) => createHash("sha256").update(JSON.stringify([task.instruction, task.visibility])).digest("hex");
const holderOf = (session: Session, callId: string) => ({ sessionId: session.id, callId });

/** A run in its creator's private chat, on an app where they can answer it, and none of a goal, an event or a comment. */
export const mayAsk = ({ auth: { current }, parent }: Pick<Session, "auth" | "parent">) =>
  !parent && !!current?.attributes.scheduledOccurrenceId && !current.attributes.eventRunId && canAskToContinue(current.authenticator, current.attributes);

/**
 * The approval of one call that covers the same step of later runs. Everything a run may not fill in stays exactly as it
 * is now. Null when the action cannot be approved with a task, or when a later run could never repeat this call: a reply
 * names the message it answers.
 */
function askedConsent(action: Record<string, unknown>, actionId: string, input: Record<string, unknown>): ConsentFields | null {
  const rule = consentRule(actionId);
  if (!rule || rule.kind === "reply") return null;
  const fields = {
    fixed: Object.fromEntries(Object.entries(input).filter(([name]) => !rule.vary.includes(name))),
    variable: Object.keys(input).filter(name => rule.vary.includes(name)),
  };
  return !consentProblem(rule, fields) && matchesConsent(action, actionId, fields, input) ? fields : null;
}

/**
 * Whether this run can ask its creator about this call now. Null leaves the step refused as in any other run. "wait" means
 * that another step of this run has the one card a task may have open. Read again on every call and again after the answer,
 * so an edit, a pause or a lost membership counts at once.
 */
export async function askable(session: Session, call: Call, standing: boolean) {
  if (!mayAsk(session)) return null;
  const auth = session.auth.current!, attrs = auth.attributes;
  const asks = asksOf(String(attrs.scheduledOccurrenceId)), step = JSON.stringify([call.account.id, call.actionId]);
  const task = await consentingTask(session.auth);
  if (!task?.createdByUserId) return null;
  const person = await creator(auth);
  if (person?.userId !== task.createdByUserId) return null;
  const [row] = await db.select({ title: tables.reminder.title, instruction: tables.reminder.instruction, visibility: tables.reminder.visibility })
    .from(tables.reminder).where(eq(tables.reminder.id, task.id));
  if (!row) return null;
  const fields = standing && task.kind !== "once" ? askedConsent(call.action, call.actionId, call.input) : null;
  const always = fields && await countsAheadOfTime(task.organizationId) && (await readTaskConsents(task.id)).length < MAX_TASK_ACTIONS
    && await approverMayUse({ ...fields, connectionId: call.account.id, connectedAccountId: call.account.connectedAccountId!, actionId: call.actionId, approvedByUserId: task.createdByUserId },
      task, call.account, [call.actionId, call.rawId]) ? fields : null;
  const holder = holderOf(session, call.callId);
  return {
    title: row.title, locale: person.locale, always,
    /** Another message in this chat declines the step. A run in its own session leaves the chat free. */
    shared: attrs.scheduledContextMode === "conversation" && attrs.scheduledOverlap !== "true",
    pin: (locale: Locale, card: { always: boolean; review?: string }): AskedStep => ({
      digest: digest(row), locale, ...(always && card.always && { always }), ...(card.review && { review: card.review }),
    }),
    /** Last, once the card is known to be complete, so a refused call never holds the task's one card. */
    claim: () => claimStep(task.id, { ...holder, step }, asks.asked < MAX_CARDS && !asks.over && !asks.declined.includes(step)),
    release: () => releaseStep(holder),
  };
}

export const WAIT_FOR_ANSWER = "Another step of this run is waiting for the person's answer, and a task asks one thing at a time. Continue with work that does not depend on this step, then call it again.";

/** Set by `answerScheduledBudget` only, after it checked the person who pressed the button. */
export function scheduledAnswer({ request, response }: {
  request: { interactionId: string; principal?: SessionAuthContext | null }; response: { principal?: SessionAuthContext | null };
}): StepChoice | null {
  const asked = request.principal, answered = response.principal;
  if (!asked?.attributes.scheduledOccurrenceId || !answered || answered.attributes.scheduledAnswer !== request.interactionId) return null;
  if (asked.principalId !== answered.principalId || asked.issuer !== answered.issuer || asked.authenticator !== answered.authenticator) return null;
  if (["orgId", "scheduledOccurrenceId", "scheduledSegmentId", "scheduledRecipientMemberId"].some(name => asked.attributes[name] !== answered.attributes[name])) return null;
  const { scheduledChoice: choice } = answered.attributes;
  return choice === "once" || choice === "always" || choice === "dont-allow" ? choice : null;
}

/**
 * Saves "Always for this task" and approves the call in one transaction. False when the task or the team's rules changed
 * while the card waited. The answer then counts for this call only, and the card says so.
 */
export async function approveForTask(auth: MemberAuth, callKey: string): Promise<boolean> {
  const current = auth.current!, orgId = String(current.attributes.orgId);
  const task = await consentingTask(auth);
  if (!task?.createdByUserId) return false;
  const userId = task.createdByUserId, actor = { organizationId: orgId, userId };
  class Changed extends Error {}
  try {
    await editTrackedReminder(actor, "agent", String(current.attributes.scheduledPlatform), task.id, {}, new Date(), async (locked, tx) => {
      const pin = await pendingActionPin(tx, orgId, current.principalId, callKey);
      if (!pin?.asked?.always || locked.status !== "active" || digest(locked) !== pin.asked.digest || await readApprovalMode(orgId, tx) === "manual") throw new Changed();
      await assertLockedReminderUpdateAllowed(tx, actor, locked, {});
      const { connectedAccountId } = JSON.parse(pin.grant) as { connectedAccountId: string };
      const consent = { ...pin.asked.always, connectionId: pin.connectionId, connectedAccountId, actionId: pin.actionId, approvedByUserId: userId };
      if (!await addTaskConsent(locked, consent, tx)) throw new Changed();
      if (!await approveConnectorTarget("connector-action-target", orgId, current.principalId, callKey, { alwaysApprove: true, tx })) throw new Changed();
    });
    return true;
  } catch (error) {
    if (!(error instanceof Changed)) console.warn("Could not save an approval with its task");
    return false;
  }
}
