import { startSlackOAuth } from "@/lib/api/slack-oauth";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const query = new URL(request.url).searchParams;
  return startSlackOAuth(request, orgId, { fromSetup: query.get("from") === "setup", reconnect: query.has("reconnect") });
}
