import { startSlackOAuth } from "@/lib/api/slack-oauth";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const from = new URL(request.url).searchParams.get("from");
  return startSlackOAuth(request, orgId, { fromSetup: from === "setup", fromApp: from === "app" });
}
