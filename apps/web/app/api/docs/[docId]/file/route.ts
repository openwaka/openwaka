import { serveDocFile } from "@/lib/api/doc-file-route";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ docId: string }> }) {
  return serveDocFile(request, (await params).docId, "attachment");
}
