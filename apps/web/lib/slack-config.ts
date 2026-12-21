export function slackHistoryLimits(env: NodeJS.ProcessEnv = process.env) {
  const approved = env.SLACK_MARKETPLACE_APPROVED === "1" || env.SLACK_MARKETPLACE_APPROVED === "true";
  return env.WAKA_MULTI_TEAM === "1" && !approved
    ? { defaultLimit: 15, maxLimit: 15, unlisted: true }
    : { defaultLimit: 20, maxLimit: 50, unlisted: false };
}

export function readSlackSettings(env: NodeJS.ProcessEnv = process.env) {
  const clientId = env.SLACK_CLIENT_ID?.trim();
  const clientSecret = env.SLACK_CLIENT_SECRET?.trim();
  const signingSecret = env.SLACK_SIGNING_SECRET?.trim();
  return clientId && clientSecret && signingSecret ? { clientId, clientSecret, signingSecret } : null;
}
