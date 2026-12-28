import { getPlatformEarlyAccess, reviewPlatformEarlyAccess } from "@/lib/api/platform-early-access";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return getPlatformEarlyAccess(request, (await params).id);
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return reviewPlatformEarlyAccess(request, (await params).id);
}
