/** Starts the refusal of an action that needs approval while nobody can give it. */
export const APPROVAL_UNATTENDED = "This action needs approval.";

/**
 * Why a step was not approved, as the run reads it. Each starts like the refusal of a run that cannot ask, so the run
 * counts as partly done and its history says why.
 */
const skip = (reason: string) => `${APPROVAL_UNATTENDED} ${reason} Do not call it again in this run. Finish the rest, and say in your reply that this step was not done.`;
export const STEP_ANSWERS = {
  "dont-allow": skip("The person did not allow it."),
  message: skip("The person wrote something else instead of answering."),
  expired: skip("Nobody answered within 24 hours."),
  unavailable: skip("The person could not be asked."),
};

/** How a card about one step ended, from the text of its answer. */
export function stepDecision(text: unknown) {
  if (text === "once" || text === "always") return "accepted";
  if (text === STEP_ANSWERS["dont-allow"] || text === STEP_ANSWERS.message) return "declined";
  return text === STEP_ANSWERS.expired ? "expired" : "failed";
}
