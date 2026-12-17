import { postOrgPromoCode } from "@/lib/api/billing";

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  return postOrgPromoCode(request, (await params).orgId);
}
