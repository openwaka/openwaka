import { runDiscordGatewayRelay } from "eve/experimental/channels/discord/gateway";

const botToken = process.env.DISCORD_BOT_TOKEN?.trim();
if (!botToken) {
  console.info("Discord Gateway relay disabled. DISCORD_BOT_TOKEN is not configured.");
} else {
  await runDiscordGatewayRelay({
    credentials: { botToken },
    messageContent: process.env.DISCORD_MESSAGE_CONTENT_INTENT === "true",
    url: process.env.EVE_URL?.trim() || undefined,
  });
}
