import { connectorPrivacyResponse } from "@/lib/api/connector-privacy";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ service: string; request: string }> }) {
  const { service, request: kind } = await params;
  return connectorPrivacyResponse(request, service, kind);
}
