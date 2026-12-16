export function readDiscordSettings(env: NodeJS.ProcessEnv = process.env) {
  const clientId = env.DISCORD_CLIENT_ID?.trim();
  const clientSecret = env.DISCORD_CLIENT_SECRET?.trim();
  const publicKey = env.DISCORD_PUBLIC_KEY?.trim();
  const botToken = env.DISCORD_BOT_TOKEN?.trim();
  if (!clientId || !clientSecret || !publicKey || !botToken) return null;
  return { clientId, clientSecret, publicKey, botToken, applicationId: env.DISCORD_APPLICATION_ID?.trim() || clientId };
}

export function discordConfigured(env: NodeJS.ProcessEnv = process.env) {
  return readDiscordSettings(env) !== null;
}

// View Channel, Send Messages, Embed Links, Attach Files, Read Message History,
// Create Public Threads and Send Messages in Threads. Discord serializes permissions as decimal strings.
export const DISCORD_BOT_PERMISSIONS = [10, 11, 14, 15, 16, 35, 38]
  .reduce((bits, shift) => bits | (BigInt(1) << BigInt(shift)), BigInt(0)).toString();
