import { serviceSignInState } from "@/lib/api/service-connect";

type Context = { params: Promise<{ orgId: string; source: string; sessionId: string }> };

export async function GET(request: Request, { params }: Context) {
  return serviceSignInState(request, await params);
}
