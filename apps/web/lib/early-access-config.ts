/**
 * Invite-only sign-up for a hosted deployment. Off unless `WAKA_EARLY_ACCESS_SINCE` is set.
 *
 * - `WAKA_EARLY_ACCESS_SINCE`: an ISO time. Accounts created before it keep creating teams as before. Keep it set after
 *   sign-up opens: it still tells the two kinds of account apart.
 * - `WAKA_EARLY_ACCESS_GATE_SINCE`: an optional later ISO time. Accounts created between the two keep creating teams
 *   without an application, and an approved one still gets its credits. Set it to the moment sign-up closes when
 *   applications were already taken while sign-up was open.
 * - `WAKA_EARLY_ACCESS_OPEN=1`: sign-up is open again. Nobody needs an application, and approved ones that were not used
 *   yet keep their credits. Only a person turns this on. No date does.
 */
export function earlyAccessSince(env: NodeJS.ProcessEnv = process.env): Date | null {
  return isoTime(env, "WAKA_EARLY_ACCESS_SINCE");
}

/** Accounts created before this time create teams without an application. Never earlier than `earlyAccessSince`. */
export function earlyAccessGateSince(env: NodeJS.ProcessEnv = process.env): Date | null {
  const since = earlyAccessSince(env);
  const gate = isoTime(env, "WAKA_EARLY_ACCESS_GATE_SINCE");
  return since && gate && gate > since ? gate : since;
}

function isoTime(env: NodeJS.ProcessEnv, name: string): Date | null {
  const value = env[name]?.trim();
  if (!value) return null;
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) throw new Error(`${name} must be an ISO time, for example 2030-01-31T00:00:00Z`);
  return time;
}

/** Whether a new account needs an approved application before it can create a team. */
export function applicationRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return earlyAccessGateSince(env) !== null && env.WAKA_EARLY_ACCESS_OPEN !== "1";
}

/** The application form, below the page's language prefix. */
export const APPLY_PATH = "/apply";
