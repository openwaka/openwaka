import { defineState } from "eve/context";

import type { RunStep } from "../../lib/stopped-runs";

const MAX_STEPS = 100;
const INPUT_CHARS = 300;

/**
 * The steps of the scheduled run in progress. They are collected as they happen, because the session of a run that starts
 * on its own ends with it and its transcript can be deleted, and because a view drops large inputs of finished calls.
 */
export type RunSteps = { segmentId: string; steps: (RunStep & { id: string })[]; dropped: number; waitingFor?: string };

export const runSteps = defineState<RunSteps | null>("waka.runSteps", () => null);

function shortInput(input: unknown) {
  const text = input === undefined ? "" : JSON.stringify(input);
  const chars = Array.from(text);
  return chars.length > INPUT_CHARS ? chars.slice(0, INPUT_CHARS).join("") + "…" : text;
}

/** The list keeps the latest steps and counts the rest. */
function withSteps(run: RunSteps, steps: RunSteps["steps"]): RunSteps {
  const extra = Math.max(0, steps.length - MAX_STEPS);
  return { ...run, steps: steps.slice(extra), dropped: run.dropped + extra };
}

/** A step counts as unsure from the moment it is requested until its result says otherwise. An invalid one never runs. */
export function stepRequested(run: RunSteps, id: string, name: string, input: unknown, invalid = false): RunSteps {
  if (run.steps.some((step) => step.id === id)) return run;
  const short = shortInput(input);
  return withSteps(run, [...run.steps, { id, name, outcome: invalid ? "not_run" as const : "unsure" as const, ...(short && { input: short }) }]);
}

/** A command that ran and failed still completes its call. One cut off at its time limit or left running may have done part of its work. */
function bashOutcome(output: unknown): RunStep["outcome"] {
  const exitCode = output !== null && typeof output === "object" && "exitCode" in output ? output.exitCode : undefined;
  return exitCode === 0 ? "done" : typeof exitCode === "number" && exitCode !== 124 ? "failed" : "unsure";
}

/** `outcome` is Eve's, or "refused" for an action that needed an approval nobody could give. */
export function stepSettled(run: RunSteps, id: string, outcome: string, output: unknown): RunSteps {
  const reported = output !== null && typeof output === "object" &&
    (("ok" in output && output.ok === false) || ("error" in output && Boolean(output.error)));
  const settled = outcome === "completed" ? (reported ? "failed" : "done") : outcome === "failed" ? "failed"
    : outcome === "rejected" ? "not_run" : outcome === "refused" ? "needs_approval" : null;
  // An interrupted call keeps what is known: unsure if it had started, needs approval if it waited for one.
  return settled ? { ...run, steps: run.steps.map((step) =>
    step.id === id && (step.outcome === "unsure" || settled === "done")
      ? { ...step, outcome: outcome === "completed" && step.name === "bash" ? bashOutcome(output) : settled } : step) } : run;
}

/** A call as the session's view has it. `outcome` is as in `stepSettled`; any other value leaves the step unsure. */
export type SeenCall = { id: string; name: string; input: unknown; invalid: boolean; outcome: string; output: unknown };

/**
 * Adds the calls that the list lost, at their place in the order of `seen`. Eve repeats an interrupted step from its
 * checkpoint, which also takes this list back, but does not send the events of the first attempt again.
 */
export function stepsRecovered(run: RunSteps, seen: readonly SeenCall[]): RunSteps {
  const listed = new Set(run.steps.map((step) => step.id));
  // Once the list is full, the calls before its first step were left out on purpose and are already counted.
  const start = run.dropped ? seen.findIndex((call) => listed.has(call.id)) : 0;
  if (start < 0) return run;
  const steps = [...run.steps];
  let next = 0;
  for (const { id, name, input, invalid, outcome, output } of seen.slice(start)) {
    if (listed.has(id)) next = steps.findIndex((step) => step.id === id) + 1;
    else steps.splice(next++, 0, ...stepSettled(stepRequested({ ...run, steps: [], dropped: 0 }, id, name, input, invalid), id, outcome, output).steps);
  }
  return steps.length === run.steps.length ? run : withSteps(run, steps);
}

/** The run stops to ask a person: the calls that wait for approval never started. */
export function stepsWaiting(run: RunSteps, ids: readonly string[], waitingFor: string | undefined): RunSteps {
  return { ...run, ...(waitingFor && { waitingFor: Array.from(waitingFor).slice(0, 1_000).join("") }),
    steps: run.steps.map((step) => ids.includes(step.id) ? { ...step, outcome: "needs_approval" as const } : step) };
}

/** Starts the list of a scheduled run, or drops the earlier one for any other turn. */
export function startSteps(segmentId: string | null) {
  updateSteps(() => segmentId ? { segmentId, steps: [], dropped: 0 } : null);
}

export function trackSteps(change: (run: RunSteps) => RunSteps) {
  updateSteps((run) => run && change(run));
}

/** Tracking never stops a run. Without session state the record says that its steps are unknown. */
function updateSteps(change: (run: RunSteps | null) => RunSteps | null) {
  try {
    runSteps.update(change);
  } catch {
    console.warn("Could not track a scheduled run's step");
  }
}

/** The steps of this run, or null where Eve has no session state to read or it belongs to another turn. */
export function stepsOf(segmentId: string): RunSteps | null {
  try {
    const run = runSteps.get();
    return run?.segmentId === segmentId ? run : null;
  } catch {
    return null;
  }
}
