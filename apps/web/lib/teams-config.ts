export function readTeamsSettings(env: NodeJS.ProcessEnv = process.env) {
  const appId = env.MICROSOFT_APP_ID?.trim() || env.TEAMS_APP_ID?.trim();
  const appPassword = env.MICROSOFT_APP_PASSWORD?.trim() || env.TEAMS_APP_PASSWORD?.trim();
  const tenantId = env.MICROSOFT_TENANT_ID?.trim() || env.TEAMS_TENANT_ID?.trim();
  if (!appId || !appPassword || !tenantId) return null;
  return { appId, appPassword, tenantId, storeAppId: env.TEAMS_STORE_APP_ID?.trim() || undefined,
    botName: env.TEAMS_BOT_NAME?.trim() || "Waka" };
}

export function teamsConfigured(env: NodeJS.ProcessEnv = process.env) {
  return !!readTeamsSettings(env);
}
