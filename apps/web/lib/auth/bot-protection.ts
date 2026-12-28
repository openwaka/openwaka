/**
 * Better Auth paths protected by Vercel BotID, relative to /api/auth. The captcha plugin in auth.ts and initBotId
 * in instrumentation-client.ts share this list.
 * Paths, methods and check levels must match so the browser sends the BotID headers the server requires to avoid a
 * 403.
 * Pin Basic (free) here. Enabling Deep Analysis in the dashboard does not change the level.
 */
export const BOT_PROTECTED_AUTH_PATHS = ["/email-otp/send-verification-otp"] as const;

export const BOT_CHECK_LEVEL = "basic" as const;

/** Browser-side initBotId protect list, including Better Auth's /api/auth prefix. */
export const BOT_PROTECTED_REQUESTS = [...BOT_PROTECTED_AUTH_PATHS.map((path) => ({
  path: `/api/auth${path}`,
  method: "POST",
  advancedOptions: { checkLevel: BOT_CHECK_LEVEL },
})), { path: "/api/early-access/apply", method: "POST", advancedOptions: { checkLevel: BOT_CHECK_LEVEL } }];
