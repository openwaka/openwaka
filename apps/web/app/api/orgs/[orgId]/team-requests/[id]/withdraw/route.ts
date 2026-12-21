import { changeRequest } from "@/lib/api/team-requests";

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; id: string }> }) {
  const { orgId, id } = await params;
  return changeRequest(request, orgId, id, "withdraw");
}
