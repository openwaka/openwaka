import { docRequestUserId } from "@/lib/api/doc-access";
import { docDataResponse, docFailure, docSnapshotParam, docVersionParam } from "@/lib/api/docs-api";

export const dynamic = "force-dynamic";
// The one request that refreshes waits for the account.
export const maxDuration = 60;

/** Current rows of a live Doc, for whoever may read the Doc at this moment. */
export async function GET(request: Request, { params }: { params: Promise<{ docId: string }> }) {
  try {
    const url = new URL(request.url);
    return await docDataResponse({ docId: (await params).docId, userId: await docRequestUserId(request), version: docVersionParam(url), snapshot: docSnapshotParam(url) });
  } catch (error) {
    return docFailure(error);
  }
}
