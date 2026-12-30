import { clearSitePreviewBlobs, deleteDocSafely, discardSitePreview, promoteSitePreview, publishSite, readSitePreview, syncSite } from "./sites";
import { SiteError } from "./site-hosting";
import { unpackSite } from "./site-source";
import { captureProductEvent } from "@/lib/analytics/product-server";
import { isOrgAdminRole } from "./org-role";
import { htmlLanguage, type Locale } from "../locale";
import { appBaseURL } from "../auth/origin";
import { docsPublicOrigin } from "../docs-origin";
import { DOC_FRAME_SCRIPT_PATH, withDocFrameScript } from "./doc-frame";
import { db, siteUrl, docDataConfirmation, docDataSources, docKind, liveDocVersions, withDocData, listDocs, listDocAccessMembers, listDocVersionAttachments, listDocVersions, readDoc, openDocAttachment, openDocHtml, restoreDoc, updateDocWithPreviousVisibility, DocError, DOC_DATA_CSP, DOC_RUNTIME_PATHS, DOC_SNAPSHOT_SHA256, type BlobStore, type DocActor, type DocVisibility, type DocAttachmentMeta } from "@waka/db";
import { docReaderPath } from "../doc-path";
import { captureDocDataChange, describeDocData, docLiveData } from "./doc-data";
import type { Doc, DocList, Sent } from "@waka/protocol/api";

export const DOC_ROBOTS_HEADER = "noindex, nofollow, noarchive, nosnippet, noimageindex";
export const DOC_ROBOTS_METADATA = {
  index: false,
  follow: false,
  noarchive: true,
  nosnippet: true,
  noimageindex: true,
} as const;
const HEADERS = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-robots-tag": DOC_ROBOTS_HEADER,
};
const DOC_ERROR_CSP = "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
/** `frame` is the snapshot inside the reader page; `inline` and `attachment` are the stored bytes unchanged. */
export type DocFileMode = "frame" | "inline" | "attachment";

export function docContentCsp(origin?: string, publishingOrigin = appBaseURL(), frame = false) {
  const sources = new Set<string>();
  // Older snapshots can pin the former app host, now the public reader, for the same runtime scripts.
  for (const candidate of [origin, publishingOrigin, docsPublicOrigin()]) {
    if (!candidate || !URL.canParse(candidate)) continue;
    const url = new URL(candidate);
    if (!["http:", "https:"].includes(url.protocol)) continue;
    for (const path of DOC_RUNTIME_PATHS) sources.add(url.origin + path);
    if (frame && candidate === origin) sources.add(`${url.origin}${DOC_FRAME_SCRIPT_PATH}`);
  }
  const scriptSrc = [...sources].join(" ") || "'none'";
  return `sandbox allow-downloads allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src ${scriptSrc}; style-src 'unsafe-inline'; img-src data: https:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`;
}
/** A page with live data gets no popups and no downloads: each could carry rows away in an address. */
export function docHtmlContentCsp(origin?: string, frame = false, live = false) {
  const url = frame && origin ? URL.parse(origin) : null;
  const runtime = url && ["http:", "https:"].includes(url.protocol) ? ` ${url.origin}${DOC_FRAME_SCRIPT_PATH}` : "";
  return `sandbox ${live ? "allow-scripts" : "allow-downloads allow-scripts allow-popups allow-popups-to-escape-sandbox"}; default-src 'none'; script-src 'unsafe-inline'${runtime}; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'${live ? `; worker-src 'none'; ${DOC_DATA_CSP}` : ""}`;
}
/** All a page with live data may connect to: the reader's own script. */
export const docConnectionAllowlist = (origin?: string) => origin ? `("${new URL(origin).origin}${DOC_FRAME_SCRIPT_PATH}")` : "()";
export function docJson(body: unknown, status = 200) { return Response.json(body, { status, headers: HEADERS }); }
export function docFailure(error: unknown) {
  if (error instanceof DocError) return docJson({ error: error.code }, ({ not_found: 404, forbidden: 403, missing_file: 410, version_conflict: 409, visibility_conflict: 409, invalid_doc: 400, render_timeout: 422, unsupported_resources: 400, data_confirmation_required: 409, data_owner_required: 403, browser_outdated: 400, site_requires_sign_in: 400, site_pdf_unsupported: 400, site_data_unsupported: 400, site_publish_required: 400, site_removal_failed_retry: 503 })[error.code]);
  if (error instanceof SiteError) return docJson({ error: "site_operation_failed", message: error.message }, 503);
  return docJson({ error: "doc_unavailable" }, 503);
}
export function docVersionParam(url: URL) {
  const raw = url.searchParams.get("version");
  if (raw === null) return undefined;
  if (!/^[1-9]\d{0,8}$/.test(raw)) throw new DocError("invalid_doc");
  return Number(raw);
}
export function docSnapshotParam(url: URL) {
  const raw = url.searchParams.get("snapshot");
  if (raw === null) return undefined;
  if (!DOC_SNAPSHOT_SHA256.test(raw)) throw new DocError("invalid_doc");
  return raw;
}
export async function docsListResponse(actor: DocActor, url: URL) {
  const offset = url.searchParams.get("offset"), limit = url.searchParams.get("limit");
  if ((offset !== null && !/^\d{1,8}$/.test(offset)) || (limit !== null && !/^\d{1,3}$/.test(limit))) throw new DocError("invalid_doc");
  return docJson(await listDocs(actor, { query: url.searchParams.get("query") ?? undefined, sort: url.searchParams.get("sort") ?? undefined, visibility: url.searchParams.get("visibility") ?? undefined, creator: url.searchParams.get("creator") ?? undefined, offset: offset === null ? undefined : Number(offset), limit: limit === null ? undefined : Number(limit) }) satisfies Sent<DocList>);
}
type BlobStoreSource = BlobStore | null | undefined | (() => BlobStore | null | undefined);
export async function docDetailResponse(docId: string, userId: string | null, version?: number, blobs?: BlobStoreSource) {
  const f = await readDoc({ docId, userId, version });
  let attachments: DocAttachmentMeta[] = [];
  let attachmentsStatus: "available" | "unavailable" = "available";
  let store: BlobStore | null | undefined;
  try {
    store = typeof blobs === "function" ? blobs() : blobs;
    if (!store) {
      attachmentsStatus = "unavailable";
    } else {
      attachments = await listDocVersionAttachments(store, { organizationId: f.doc.organizationId, docId: f.doc.id, versionId: f.version.id });
    }
  } catch {
    store = null;
    attachmentsStatus = "unavailable";
  }
  const preview = f.canManage && f.sourceFormat === "app" ? await readSitePreview(store, f.doc.organizationId, f.doc.id) : null;
  // Members see the team in the reader's toolbar; visitors get no organization identifiers.
  const organization = f.member ? await db.query.organization.findFirst({ where: { id: f.doc.organizationId }, columns: { name: true } }).then((row) => row ?? null) : null;
  const live = await liveDocVersions([f.version.id, f.currentVersionId]);
  const detail = { id: f.doc.id, title: f.doc.title, kind: docKind(live.has(f.currentVersionId), f.sourceFormat),
    siteUrl: f.member && f.sourceFormat === "app" ? siteUrl(f.doc.id) : null,
    sitePreview: preview ? { previewUrl: preview.previewUrl, baseVersion: preview.baseVersion, changes: preview.changes, ...(preview.title ? { title: preview.title } : {}), sourceSha256: preview.sourceSha256, createdAt: preview.createdAt } : null,
    // A site reads its own data after sign-in. Only embedded pages use the reader’s live data endpoint.
    live: f.sourceFormat !== "app" && live.has(f.version.id), visibility: f.doc.visibility, organizationId: f.member ? f.doc.organizationId : undefined, organizationName: organization?.name,
    viewerRelation: !f.member ? "visitor" : !f.doc.createdByUserId ? "service_created" : f.doc.createdByUserId === userId ? "creator" : "other_member",
    member: f.member, canManage: f.canManage, currentVersion: f.currentVersion, attachments, attachmentsStatus,
    createdByUserId: f.canManage ? f.doc.createdByUserId : undefined,
    sharedMembers: f.canManage && userId ? f.doc.visibility === "specific"
      ? await listDocAccessMembers({ organizationId: f.doc.organizationId, userId }, docId) : [] : undefined,
    version: { number: f.version.number, sourceFormat: f.version.sourceFormat, createdAt: f.version.createdAt, size: f.version.size, snapshot: f.version.sourceSha256 } };
  return docJson(detail satisfies Sent<Doc>);
}
export async function docHistoryResponse(actor: DocActor, docId: string) {
  const versions = await listDocVersions(actor, docId);
  return docJson({ items: versions.map(v => ({ number: v.number, sourceFormat: v.sourceFormat, createdAt: v.createdAt, publisherName: v.publisher?.name ?? null })) });
}
/** Nothing changed yet: the dialog shows this, and sends `confirm` back when the person agrees. */
async function dataConfirmation(versionId: string, visibility: DocVisibility, memberIds: string[]) {
  const records = await docDataSources(versionId);
  return docJson({ error: "data_confirmation_required", confirm: await docDataConfirmation(versionId, records, visibility, memberIds), sources: await describeDocData(records) }, 409);
}
/** Change a Doc's title or who can open it, and count a change of visibility. */
export async function manageDoc(actor: DocActor & { role?: string; source?: "agent" }, docId: string, patch: Parameters<typeof updateDocWithPreviousVisibility>[2]) {
  const { doc, previousVisibility } = await updateDocWithPreviousVisibility(actor, docId, patch, syncSite);
  if (doc.visibility !== previousVisibility) {
    const live = await readDoc({ ...actor, docId }).then(found => liveDocVersions([found.currentVersionId])).then(ids => ids.size > 0, () => undefined);
    captureProductEvent("waka_doc_visibility_changed", { userId: actor.userId, orgId: actor.organizationId, source: actor.source }, { from_scope: previousVisibility, to_scope: doc.visibility, actor_role: actor.role ? isOrgAdminRole(actor.role) ? "admin" : "member" : undefined, live });
  }
  return doc;
}
export async function docManageResponse(actor: DocActor & { role?: string }, docId: string, body: unknown) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new DocError("invalid_doc");
  const b = body as Record<string, unknown>;
  if (Object.keys(b).some(k => !["title", "visibility", "confirmPublic", "sharedMemberIds", "confirmData"].includes(k))
    || (b.confirmData !== undefined && typeof b.confirmData !== "string")
    || (b.title !== undefined && typeof b.title !== "string")
    || (b.visibility !== undefined && b.visibility !== "team" && b.visibility !== "specific" && b.visibility !== "public")
    || (b.sharedMemberIds !== undefined && (!Array.isArray(b.sharedMemberIds) || b.sharedMemberIds.some(id => typeof id !== "string")))) {
    throw new DocError("invalid_doc");
  }
  if (b.visibility === "public" && b.confirmPublic !== true) return docJson({ error: "public_confirmation_required" }, 400);
  const patch = { title: b.title as string | undefined, visibility: b.visibility as DocVisibility | undefined, sharedMemberIds: b.sharedMemberIds as string[] | undefined, confirmData: b.confirmData as string | undefined };
  const updated = await manageDoc(actor, docId, patch).catch(async error => {
    if (!(error instanceof DocError) || error.code !== "data_confirmation_required") throw error;
    const { doc, version } = await readDoc({ ...actor, docId });
    return dataConfirmation(version.id, patch.visibility ?? doc.visibility, patch.sharedMemberIds ?? []);
  });
  return updated instanceof Response ? updated : docJson(updated);
}
export async function docRestoreResponse(actor: DocActor, docId: string, body: unknown, blobs: BlobStore) {
  const b = body as { version?: number; expectedVersion?: number; confirmRestore?: boolean; confirmData?: unknown } | null;
  if (!b || (b.confirmData !== undefined && typeof b.confirmData !== "string") || b.confirmRestore !== true || !Number.isSafeInteger(b.version) || b.version! < 1 || !Number.isSafeInteger(b.expectedVersion) || b.expectedVersion! < 1) throw new DocError("invalid_doc");
  const r = await restoreDocVersion(actor, docId, { version: b.version!, expectedVersion: b.expectedVersion!, confirmData: b.confirmData }, blobs, "reader").catch(async error => {
    if (!(error instanceof DocError) || error.code !== "data_confirmation_required") throw error;
    const { doc, version } = await readDoc({ ...actor, docId, version: b.version });
    return dataConfirmation(version.id, doc.visibility, doc.visibility === "specific" ? (await listDocAccessMembers(actor, docId)).map(member => member.memberId) : []);
  });
  if (r instanceof Response) return r;
  return docJson({ id: r.doc.id, version: r.version.number, ...(r.version.sourceFormat === "app" && { storedDataRestored: false }) });
}
export async function restoreDocVersion(actor: DocActor, docId: string, { version, expectedVersion, confirmData }: { version: number; expectedVersion: number; confirmData?: string }, blobs: BlobStore, surface: "reader" | "chat") {
  const restored = await restoreDoc(actor, docId, version, expectedVersion, blobs, confirmData, async (source, { data, restoredVersionId }) =>
    publishSite({ actor, docId, expectedVersion, blobs, files: await unpackSite(source), restore: true, data, restoredVersionId, confirmData }));
  captureProductEvent("waka_doc_version_restored", {
    userId: actor.userId, orgId: actor.organizationId, key: restored.version.id, at: restored.version.createdAt, ...(surface === "chat" && { source: "agent" as const }),
  }, { source_surface: surface });
  await captureDocDataChange(restored, actor, surface);
  return restored;
}
export async function docSitePreviewPromoteResponse(actor: DocActor, docId: string, body: unknown, blobs: BlobStore) {
  const b = body as { expectedVersion?: unknown; sourceSha256?: unknown } | null;
  if (!b || !Number.isSafeInteger(b.expectedVersion) || (b.expectedVersion as number) < 1
    || typeof b.sourceSha256 !== "string" || !DOC_SNAPSHOT_SHA256.test(b.sourceSha256)) throw new DocError("invalid_doc");
  const promoted = await promoteSitePreview({
    actor, docId, expectedVersion: b.expectedVersion as number, expectedSourceSha256: b.sourceSha256, blobs,
  });
  return docJson({ id: promoted.doc.id, version: promoted.version.number, siteUrl: siteUrl(promoted.doc.id) });
}
export async function docSitePreviewDiscardResponse(actor: DocActor, docId: string, blobs: BlobStore) {
  return docJson(await discardSitePreview({ actor, docId, blobs }));
}
export async function docDeleteResponse(actor: DocActor, docId: string, blobs: BlobStore) {
  const deleted = await deleteDocSafely(actor, docId, blobs);
  await clearSitePreviewBlobs(blobs, actor.organizationId, docId);
  return docJson(deleted);
}
export function docInlineFailure(error: unknown, login?: { docId: string; version?: number }, locale: Locale = "en") {
  const next = login && docReaderPath(login.docId, login.version);
  const copy = {
    en: { title: "Document unavailable", retry: "Refresh or sign in with an authorized account.", signIn: "Sign in" },
    zh: { title: "文档暂时无法显示", retry: "请刷新重试，或使用有权限的账号登录。", signIn: "登录" },
    "pt-BR": { title: "Documento indisponível", retry: "Atualize ou entre com uma conta autorizada.", signIn: "Entrar" },
    de: { title: "Dokument nicht verfügbar", retry: "Aktualisieren Sie die Seite oder melden Sie sich mit einem berechtigten Konto an.", signIn: "Anmelden" },
  }[locale];
  if (error instanceof DocError && error.code === "browser_outdated") Object.assign(copy, {
    en: { title: "Update your browser to see this site", retry: "This site shows live data. Open it in a current version of Chrome, Edge, Safari or Firefox, or download it as a PDF." },
    zh: { title: "请更新浏览器后查看此站点", retry: "此站点包含实时数据。请用最新版 Chrome、Edge、Safari 或 Firefox 打开，或下载 PDF。" },
    "pt-BR": { title: "Atualize seu navegador para ver este site", retry: "Este site mostra dados ao vivo. Abra em uma versão atual do Chrome, Edge, Safari ou Firefox, ou baixe em PDF." },
    de: { title: "Aktualisieren Sie Ihren Browser, um diese Website zu sehen", retry: "Diese Website zeigt Live-Daten. Öffnen Sie sie in einer aktuellen Version von Chrome, Edge, Safari oder Firefox oder laden Sie sie als PDF herunter." },
  }[locale]);
  const signIn = next ? `<a href="/login?next=${encodeURIComponent(next)}">${copy.signIn}</a>` : "";

  return new Response(`<!doctype html><html lang="${htmlLanguage(locale)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${copy.title}</title><body style="font:16px system-ui;padding:32px"><h1>${copy.title}</h1><p>${copy.retry}</p>${signIn}</body></html>`, { status: docFailure(error).status, headers: { ...HEADERS, "content-type": "text/html; charset=utf-8", "content-security-policy": DOC_ERROR_CSP } });
}
export function docFileHeaders(title: string, version: number, format: "html" | "pdf", disposition = "attachment") {
  const name = encodeURIComponent(`${title}-v${version}.${format}`).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return { ...HEADERS, "content-disposition": `${disposition}; filename*=UTF-8''${name}` };
}

export async function docDataResponse(input: { docId: string; userId: string | null; version?: number; snapshot?: string }) {
  const found = await readDoc(input);
  if (input.snapshot !== undefined && found.version.sourceSha256 !== input.snapshot) throw new DocError("not_found");
  if (found.sourceFormat === "app") throw new DocError("site_data_unsupported");
  // An open page whose accounts were deleted since asks once more. No sources is the answer that clears its rows.
  return docJson({ ...(await docLiveData(found, true) ?? { sources: {}, nextRefreshAt: null }), currentVersion: found.currentVersion });
}

type DocFileInput = { blobs: BlobStore; docId: string; userId: string | null; version?: number; snapshot?: string; mode?: DocFileMode; origin?: string; signal?: AbortSignal;
  /** The browser's Sec-Fetch-Dest and Sec-Fetch-Site. Plain-HTTP hosts do not get them. */
  destination?: string | null; site?: string | null; userAgent?: string | null };

/**
 * Chromium connects to the host of a navigation before the policy stops it, so a page that keeps setting its own `location` can
 * send its rows out in host names. Only `Connection-Allowlist` prevents that, from Chromium 152. Firefox and WebKit do not connect.
 */
function stopsConnections(userAgent = "") {
  const chromium = /Chrom(?:e|ium)\/(\d+)/.exec(userAgent);
  return chromium ? Number(chromium[1]) >= 152 : /(?:Firefox|AppleWebKit)\//.test(userAgent);
}

async function docLiveFileResponse(input: DocFileInput, f: Awaited<ReturnType<typeof openDocHtml>>, sources: Parameters<typeof withDocData>[1]) {
  const elsewhere = async (location: string) => { await f.body.cancel(); return new Response(null, { status: 303, headers: { ...HEADERS, location } }); };
  if (input.mode !== "frame") {
    // A saved page has no response headers, so nothing would stop its connections. A PDF runs no script.
    const query = new URLSearchParams({ ...(input.version ? { version: String(input.version) } : {}), ...(input.snapshot ? { snapshot: input.snapshot } : {}) });
    return elsewhere(`/api/docs/${encodeURIComponent(input.docId)}/pdf${query.size ? `?${query}` : ""}`);
  }
  // A security boundary, not a convenience: in a tab of its own the page could navigate away with its rows, and Chromium would
  // follow its speculation rules, which can send whole rows. Without proof of the frame, the reader sends them instead.
  if (input.destination === "document") return elsewhere(docReaderPath(input.docId, input.version));
  if (!stopsConnections(input.userAgent ?? undefined)) { await f.body.cancel(); throw new DocError("browser_outdated"); }
  const page = withDocData(Buffer.from(await new Response(f.body).arrayBuffer()), input.destination === "iframe" ? sources : {});
  return new Response(withDocFrameScript(new Blob([page]).stream(), page.byteLength), {
    headers: {
      ...docFileHeaders(f.doc.title, f.version.number, "html", "inline"),
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": docHtmlContentCsp(input.origin, true, true),
      "connection-allowlist": docConnectionAllowlist(input.origin),
      "x-dns-prefetch-control": "off",
    },
  });
}

export async function docFileResponse(input: DocFileInput) {
  const f = await openDocHtml(input);
  const frame = input.mode === "frame";
  const interactive = f.version.sourceFormat === "html";
  // A framed page may not replace itself with another Doc, whose rules can be looser than its own.
  if (frame && interactive && input.destination === "iframe" && input.site !== "same-origin") {
    await f.body.cancel();
    throw new DocError("not_found");
  }
  const live = await docLiveData(f, !frame);
  if (live) return docLiveFileResponse(input, f, live.sources);
  return new Response(frame ? withDocFrameScript(f.body, interactive ? f.version.size : undefined) : f.body, {
    headers: {
      ...docFileHeaders(f.doc.title, f.version.number, "html", input.mode === "attachment" || !input.mode ? "attachment" : "inline"),
      ...(frame ? {} : { "content-length": String(f.version.size) }),
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": interactive ? docHtmlContentCsp(input.origin, frame) : docContentCsp(input.origin, undefined, frame),
    },
  });
}
export async function docAttachmentResponse(input: { blobs: BlobStore; docId: string; userId: string | null; version?: number; snapshot?: string; name: string; signal?: AbortSignal }) {
  const f = await openDocAttachment(input);
  const encoded = encodeURIComponent(f.name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const ext = /\.[A-Za-z0-9]{1,16}$/.exec(f.name)?.[0] ?? "";
  const stem = ext ? f.name.slice(0, -ext.length) : f.name;
  const asciiStem = stem.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const asciiFallback = `${!asciiStem || /^_+$/.test(asciiStem) ? "attachment" : asciiStem}${ext}`;
  return new Response(f.body, {
    headers: {
      ...HEADERS,
      "content-length": String(f.size),
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`,
    },
  });
}
