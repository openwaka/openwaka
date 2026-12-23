import { docDomainsResponse } from "@/lib/api/doc-domains";
import { docFailure } from "@/lib/api/docs-api";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string; docId: string }> }) {
  try {
    return await docDomainsResponse(request, await params);
  } catch (error) {
    return docFailure(error);
  }
}

export const POST = GET;
