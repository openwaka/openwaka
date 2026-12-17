/** The AI SDK can also use a Vercel OIDC token when the API key is empty. */
export function localGatewayHint(env, mode) {
  if (env.AI_GATEWAY_API_KEY?.trim() || env.VERCEL_OIDC_TOKEN?.trim()) return undefined;

  const setup = mode === "compose"
    ? "docker/.env and run docker compose up -d from the docker directory"
    : "the repository-root .env and restart pnpm dev:all";
  return `No AI Gateway credentials found. You can still use the console. For AI replies, set AI_GATEWAY_API_KEY in ${setup}.`;
}
