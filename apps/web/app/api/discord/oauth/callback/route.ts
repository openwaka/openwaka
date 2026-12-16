import { handleDiscordOAuthCallback } from "@/lib/api/discord-oauth";

export async function GET(request: Request) {
  return handleDiscordOAuthCallback(request);
}
