import { isDeepStrictEqual } from "node:util";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, tables, type Database } from "@waka/db";

import { MAX_TASK_ACTIONS } from "./scheduled-consent";

const table = tables.reminderToolConsent;

/** One action a person approved for every run of a task. */
export type TaskConsent = Pick<typeof table.$inferSelect, "connectionId" | "connectedAccountId" | "actionId" | "fixed" | "variable" | "approvedByUserId">;

const { connectionId, connectedAccountId, actionId, fixed, variable, approvedByUserId } = table;
const columns = { connectionId, connectedAccountId, actionId, fixed, variable, approvedByUserId };

/** A task's approvals in the order its card named them. */
export function readTaskConsents(reminderId: string, tx: Database = db): Promise<TaskConsent[]> {
  return tx.select(columns).from(table).where(eq(table.reminderId, reminderId)).orderBy(asc(table.id));
}

/** The approvals of several tasks in one query, by task. */
export async function listTaskConsents(reminderIds: string[]) {
  const byTask = new Map<string, TaskConsent[]>();
  if (!reminderIds.length) return byTask;
  const rows = await db.select({ reminderId: table.reminderId, ...columns }).from(table).where(inArray(table.reminderId, reminderIds)).orderBy(asc(table.id));
  for (const { reminderId, ...consent } of rows) byTask.set(reminderId, [...byTask.get(reminderId) ?? [], consent]);
  return byTask;
}

/** Adds one approval to a task, inside a transaction that holds the task's row. False when the task has as many as it may. */
export async function addTaskConsent(task: { id: string; organizationId: string }, consent: TaskConsent, tx: Database) {
  const held = await readTaskConsents(task.id, tx);
  if (held.some(other => isDeepStrictEqual(other, consent))) return true;
  if (held.length >= MAX_TASK_ACTIONS) return false;
  await tx.insert(table).values({ ...consent, organizationId: task.organizationId, reminderId: task.id });
  return true;
}

/** Removes one approval of a task. False when it is already gone. */
export async function removeTaskConsent(reminderId: string, id: string, tx: Database) {
  return (await tx.delete(table).where(and(eq(table.reminderId, reminderId), eq(table.id, id))).returning({ id: table.id })).length > 0;
}

export async function clearTaskConsents(reminderId: string, tx: Database) {
  await tx.delete(table).where(eq(table.reminderId, reminderId));
}

/** Keeps these approvals of a task as they are, with who approved them and when, and removes the others. */
export async function keepTaskConsents(reminderId: string, kept: TaskConsent[], tx: Database) {
  const rows = await tx.select({ id: table.id, ...columns }).from(table).where(eq(table.reminderId, reminderId));
  const gone = rows.flatMap(({ id, ...consent }) => kept.some(other => isDeepStrictEqual(other, consent)) ? [] : [id]);
  if (gone.length) await tx.delete(table).where(inArray(table.id, gone));
}

/** Replace all approvals of a task inside the transaction that saves the task, so its card and its row never differ. */
export async function replaceTaskConsents(task: { id: string; organizationId: string }, consents: TaskConsent[], tx: Database) {
  await clearTaskConsents(task.id, tx);
  if (consents.length) await tx.insert(table).values(consents.map(consent => ({ ...consent, organizationId: task.organizationId, reminderId: task.id })));
}
