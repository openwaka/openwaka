import { startDiscordInstallOAuth } from "@/lib/api/discord-oauth";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  return startDiscordInstallOAuth(request, (await params).orgId);
}
