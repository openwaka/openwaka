import { disconnectServiceAccount } from "@/lib/api/service-connect";

type Context = { params: Promise<{ orgId: string; source: string; targetId: string }> };

export async function DELETE(request: Request, { params }: Context) {
  return disconnectServiceAccount(request, await params);
}
