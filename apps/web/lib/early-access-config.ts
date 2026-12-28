/**
 * Invite-only sign-up for a hosted deployment. Off unless `WAKA_EARLY_ACCESS_SINCE` is set.
 *
 * - `WAKA_EARLY_ACCESS_SINCE`: an ISO time. Accounts created before it keep creating teams as before. Keep it set after
 *   sign-up opens: it still tells the two kinds of account apart.
 * - `WAKA_EARLY_ACCESS_OPEN=1`: sign-up is open again. Nobody needs an application, and approved ones that were not used
 *   yet keep their credits. Only a person turns this on. No date does.
 */
export function earlyAccessSince(env: NodeJS.ProcessEnv = process.env): Date | null {
  const value = env.WAKA_EARLY_ACCESS_SINCE?.trim();
  if (!value) return null;
  const since = new Date(value);
  if (Number.isNaN(since.getTime())) throw new Error("WAKA_EARLY_ACCESS_SINCE must be an ISO time, for example 2030-01-31T00:00:00Z");
  return since;
}

/** Whether a new account needs an approved application before it can create a team. */
export function applicationRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return earlyAccessSince(env) !== null && env.WAKA_EARLY_ACCESS_OPEN !== "1";
}

/** The application form, below the page's language prefix. */
export const APPLY_PATH = "/apply";
