import { platformRequest } from "@/lib/api/platform-auth";
import { getPlatformOrganization } from "@/lib/api/platform-organizations";

export async function GET(request: Request, { params }: { params: Promise<{ organizationId: string }> }) {
  return platformRequest(request, async () => getPlatformOrganization((await params).organizationId, new URL(request.url).searchParams.get("trial") === "1"));
}
