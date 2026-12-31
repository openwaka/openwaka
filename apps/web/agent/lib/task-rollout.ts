import { defineState } from "eve/context";
import { defineHarness } from "eve/experimental/harness";
import { isUnifiedGoalsEnabled } from "../../lib/feature-flags";
import { memberScope, type MemberAuth } from "./tool-support";

// Eve memo keys are local to a definition. Snapshot the team choice once for all definitions,
// including the rebuild when an approval resumes. A turn predating this hook keeps the old tools.
const choice = defineState<string | null>("waka.unifiedGoalsTurn", () => null);

export async function selectTaskTools(turnId: string, auth: MemberAuth) {
  const scope = memberScope(auth);
  const attrs = auth.current?.attributes;
  const enabled = scope && !attrs?.scheduledOccurrenceId && !attrs?.eventRunId && await isUnifiedGoalsEnabled(scope.orgId);
  choice.update(() => enabled ? turnId : null);
}

export function unifiedTurn(ctx: { turn?: { id: string } | null }) {
  if (!ctx.turn) return false;
  try {
    return choice.get() === ctx.turn.id;
  } catch {
    // Standalone evaluations have no Eve session.
    return false;
  }
}

// The base instructions are static Markdown. Replace only their management directions and
// the corresponding reminder guidance, without adding a conflicting instruction to history.
export function taskGuidance(text: string) {
  return text
    .replace("Use list_scheduled_tasks to find a task, update_scheduled_task to change, pause or resume it and cancel_scheduled_task to cancel it permanently.",
      "Read tasks before creating or changing work. If several match, ask which one. Use tasks for pause, complete or resume and update_scheduled_task for edits.")
    .replace("and cancel_scheduled_task only when it is truly no longer needed", "and tasks with complete only when it is truly no longer needed")
    .replace("cancel it with cancel_scheduled_task", "cancel it")
    .replace("To pause or stop a task for now, set its status to paused with update_scheduled_task. Use cancel_scheduled_task only when the person wants it gone for good, and name the task by title and schedule.", "Name the task by title and schedule.")
    .replace("Use update_scheduled_task to edit or pause a task.", "Use update_scheduled_task to edit a task.")
    .replace("To cancel for good, use cancel_scheduled_task and wait for approval.", "Complete a one-off reminder only to cancel it, with approval.")
    .replaceAll("list_scheduled_tasks", "tasks");
}

export const taskInstructions = defineHarness({
  async instructions(ctx, below) {
    const blocks = await below();
    return unifiedTurn(ctx) ? blocks.map(block => ({ ...block, text: taskGuidance(block.text) })) : blocks;
  },
});
