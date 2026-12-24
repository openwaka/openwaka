import { isResumeRunsEnabled } from "../feature-flags";
import { readStoppedRun } from "../stopped-runs";
import type { OrgActor } from "./org-context";
import { loadReminderRuns, ownRun } from "./reminders-api";

/** A stopped run its creator may continue. Null in every other case, so a caller cannot tell which one it was. */
export async function continuableRun(actor: Pick<OrgActor, "organizationId" | "userId">, runId: string) {
  if (!await isResumeRunsEnabled(actor.organizationId)) return null;
  const own = await ownRun(actor, runId);
  const record = own && await readStoppedRun({ orgId: actor.organizationId, userId: actor.userId }, own.id);
  if (!record) return null;
  const { runs } = await loadReminderRuns([own.reminder], 1, own.id);
  const messages = runs.get(own.reminder.id)?.find((run) => run.id === own.id)?.messages ?? [];
  return { id: own.id, title: own.reminder.title, instruction: own.reminder.instruction, messages, ...record };
}

export type ContinuableRun = NonNullable<Awaited<ReturnType<typeof continuableRun>>>;
