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
  const view = runs.get(own.reminder.id)?.find((run) => run.id === own.id);
  // Chat apps show their messages only in the chat, so `messages` can be empty although something was posted there.
  const posted = view?.status === "delivered" ? "yes" as const
    : view?.status === "awaiting_reply" ? "waiting" as const
    : view?.status === "unknown" || view?.reason === "teams_recipient_unavailable" ? "unsure" as const : undefined;
  return { id: own.id, title: own.reminder.title, instruction: own.reminder.instruction, channel: view?.channel ?? "web", messages: view?.messages ?? [], posted, ...record };
}

export type ContinuableRun = NonNullable<Awaited<ReturnType<typeof continuableRun>>>;
