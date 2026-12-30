import { siteFileResponse } from "@/lib/api/site-file-api";

export async function POST(request: Request, { params }: { params: Promise<{ docId: string }> }) {
  return siteFileResponse(request, (await params).docId);
}
