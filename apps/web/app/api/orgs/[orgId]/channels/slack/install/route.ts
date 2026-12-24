import { startSlackOAuth } from "@/lib/api/slack-oauth";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  return startSlackOAuth(request, orgId, { fromSetup: new URL(request.url).searchParams.get("from") === "setup" });
}
