import { openSite } from "@/lib/api/site-open";

export async function GET(request: Request, { params }: { params: Promise<{ docId: string }> }) {
  return openSite(request, (await params).docId);
}
