type Env = Record<string, string | undefined>;

function httpsOrigin(host: string | undefined): string | undefined {
  const trimmed = host?.trim();
  return trimmed ? `https://${trimmed}` : undefined;
}

/** Use the branch domain for Preview and the project domain for Production. */
export function appBaseURL(env: Env = process.env): string | undefined {
  const configured = env.BETTER_AUTH_URL?.trim();
  if (configured) return configured;
  if (env.VERCEL_ENV !== "preview") {
    const production = httpsOrigin(env.VERCEL_PROJECT_PRODUCTION_URL);
    if (production) return production;
  }
  return httpsOrigin(env.VERCEL_BRANCH_URL) ?? httpsOrigin(env.VERCEL_URL);
}

export function authBaseURL(env: Env = process.env): string {
  return appBaseURL(env) ?? `http://localhost:${env.PORT || "3000"}`;
}

/**
 * Slack and the services we registered OAuth apps with accept only the callback addresses saved there. After a domain change,
 * WAKA_OAUTH_CALLBACK_ORIGIN keeps sending the old one until those apps have the new one.
 */
export function oauthCallbackOrigin(env: Env = process.env): string | undefined {
  return env.WAKA_OAUTH_CALLBACK_ORIGIN?.trim() || appBaseURL(env);
}

/** The address Slack returns the browser to. */
export function slackCallbackUrl(path: string, env: Env = process.env): string {
  return new URL(path, oauthCallbackOrigin(env) ?? authBaseURL(env)).href;
}

/** On Preview, both the branch alias and deployment URL serve the same deployment. Better Auth must trust both origins. */
export function previewTrustedOrigins(env: Env = process.env): string[] {
  if (env.VERCEL_ENV !== "preview") return [];
  return [httpsOrigin(env.VERCEL_BRANCH_URL), httpsOrigin(env.VERCEL_URL)].filter(
    (origin): origin is string => origin !== undefined,
  );
}
