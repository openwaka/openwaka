import { startServiceSignIn } from "@/lib/api/service-connect";

type Context = { params: Promise<{ orgId: string; source: string }> };

export async function POST(request: Request, { params }: Context) {
  return startServiceSignIn(request, await params);
}
