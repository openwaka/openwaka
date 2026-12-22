export function localMemberEvalsEnabled(env: NodeJS.ProcessEnv) {
  return env.WAKA_MEMBER_EVALS === "1" && !env.VERCEL && !env.VERCEL_ENV && !env.VERCEL_TARGET_ENV
    && env.NODE_ENV !== "production";
}

/** A member-eval session from the local runner: its authenticator, not a channel thread, proves the member's web chat. */
export function localEvalWebChat(attributes: Record<string, unknown> | undefined, env: NodeJS.ProcessEnv) {
  return attributes?.evalWebChat === "1" && localMemberEvalsEnabled(env) && env.EVE_DEV === "1" && env.EVE_EVALUATION === "1";
}
