import { siteDataResponse } from "@/lib/api/site-data-api";

export async function POST(request: Request, { params }: { params: Promise<{ docId: string }> }) {
  return siteDataResponse(request, (await params).docId);
}
