import { resolveAppSessionUserId } from "../auth/session-user";
import { authBaseURL } from "../auth/origin";
import { DOC_DOMAIN_ORIGIN, docsPublicOrigin, isDocsPublicHost } from "../docs-origin";
import { requestLocale } from "@/lib/locale";
import { recordDocOpened } from "../quiet-tasks";
import { workspaceBlobStore } from "./blob-runtime";
import { docRequestUserId } from "./doc-access";
import { docFailure, docVersionParam, docSnapshotParam, docFileResponse, docInlineFailure } from "./docs-api";

export async function serveDocFile(request: Request, docId: string, mode: "frame" | "attachment") {
  try {
    const url = new URL(request.url);
    // Installed clients open ordinary Docs directly in a WebView.
    const appUserId = mode === "attachment" && url.searchParams.get("inline") === "1" && !isDocsPublicHost(request)
      ? await resolveAppSessionUserId(request) : null;
    const userId = appUserId ?? await docRequestUserId(request);
    const version = docVersionParam(url);
    const blobs = workspaceBlobStore();
    // Next can construct request.url from its bind address. The frame script must match the browser's origin.
    const share = docsPublicOrigin();
    const origin = request.headers.get(DOC_DOMAIN_ORIGIN) ??
      (share ? (isDocsPublicHost(request) ? share : new URL(authBaseURL()).origin) : url.origin);
    const response = await docFileResponse({
      blobs, docId, mode: appUserId ? "app" : mode, origin, signal: request.signal,
      destination: request.headers.get("sec-fetch-dest"), site: request.headers.get("sec-fetch-site"), userAgent: request.headers.get("user-agent"),
      userId, version, snapshot: docSnapshotParam(url),
    });
    await recordDocOpened(docId).catch(() => console.warn("Could not note an opened Doc"));
    return response;
  } catch (error) {
    // Framed, the reader page handles sign-in; a link inside the frame would load the app inside the frame.
    return mode === "frame" ? docInlineFailure(error, requestLocale(request.headers) ?? "en") : docFailure(error);
  }
}
