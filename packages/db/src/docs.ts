import { transaction, db as database, requireRow, type Database, type Where, whereSql } from "./client";
import * as tables from "./schema";

import { and, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import {
  DocError,
  DOC_MAX_BYTES,
  docSourceFingerprint,
  DOC_SOURCE_MAX_BYTES,
  DOC_ASSET_MAX_BYTES,
  DOC_MAX_ASSETS,
  DOC_ATTACHMENT_MAX_BYTES,
  DOC_MAX_ATTACHMENTS,
  DOC_SNAPSHOT_SHA256,
  isHttpsDocImage,
  isValidDocAttachmentName,
  isValidDocAttachmentPath,
  DOC_ASSET_PATH,
  type DocSourceFormat,
  type DocAsset,
  type DocAttachment,
  type DocAttachmentMeta,
} from "./doc-source";
import { DOC_DATA_BLOCKED_HTML, DOC_DATA_HEAD, docDataFingerprint, docKind, withDocData, type DocDataSource, type DocDataView } from "./doc-data";
import { docDataSources, liveDocVersions, saveDocDataSources } from "./doc-data-store";
import { DOC_UI_KIT } from "./doc-ui-kit";
import { openMcpOAuth } from "./mcp-server";
import { parse, serialize, parseFragment, type DefaultTreeAdapterMap } from "parse5";
import { randomUUID } from "node:crypto";

import { deleteObjectKeys, webhookMemoryKeys, webhookTargets } from "./deletion";
import { sha256Hex, type BlobStore } from "./blob-store";


export type DocVisibility = typeof tables.doc.$inferSelect.visibility;
export type DocActor = {
  /** Shared chat drafts and replies must never expose specific Docs. */
  teamOnly?: boolean;
  organizationId: string;
  userId: string;
};
// A server-verified team service can read this team's publications without impersonating a member.
// A symbol keeps the grant out of serialized request bodies and out of write APIs (DocActor).
const teamRead = Symbol("teamDocReader");
export function teamDocReader(organizationId: string) {
  return { organizationId, userId: null, teamOnly: true, [teamRead]: true } as const;
}

// Only server code can issue this publication grant. It carries no member or sharing privileges.
const teamPublish = Symbol("teamDocPublisher");
const teamTask = Symbol("teamTask");
// Undefined is the normal publisher. Null means creation only, with no identified owner.
const guestOwner = Symbol("guestDocOwner");
type ScheduledEdit = { reminderId: string; occurrenceId: string; segmentId: string };
export function teamDocPublisher(organizationId: string, run?: ScheduledEdit, guest?: string | null) {
  return { ...teamDocReader(organizationId), [teamPublish]: true, [teamTask]: run, [guestOwner]: guest } as const;
}
type Publisher = DocActor | ReturnType<typeof teamDocPublisher>;

export { DocError, DOC_MAX_BYTES } from "./doc-source";
/** The reader scripts a Markdown snapshot may load. Published snapshots keep the version they were rendered with. */
export const DOC_RUNTIME_PATHS = ["/docs-runtime/v1/ui.js", "/docs-runtime/v1/mermaid.min.js", "/docs-runtime/v2/ui.js"] as const;
const DOC_RUNTIME_FILES = new Set<string>(DOC_RUNTIME_PATHS);

async function authority(actor: Publisher, db: Database = database) {
  if (actor.userId === null) {
    if (!actor[teamPublish]) throw new DocError("not_found");
    const run = actor[teamTask];
    if (run) {
      // Bind the creator to this assistant segment. Recheck task and role under the Doc lock at commit.
      const { reminder, reminderOccurrence: occurrence, message, member } = tables;
      const [task] = await db.select({ creator: reminder.createdByUserId }).from(reminder)
        .innerJoin(occurrence, eq(occurrence.reminderId, reminder.id))
        .innerJoin(message, eq(message.turnId, occurrence.messageId))
        .where(and(
          eq(reminder.id, run.reminderId), eq(reminder.organizationId, actor.organizationId), eq(reminder.visibility, "org"),
          eq(occurrence.id, run.occurrenceId), eq(occurrence.status, "executed"),
          eq(message.id, run.segmentId), eq(message.organizationId, actor.organizationId), eq(message.role, "assistant"),
        )).for("share");
      if (!task) throw new DocError("forbidden");
      const [creator] = task.creator ? await db.select({ userId: member.userId, role: member.role }).from(member).where(and(
        eq(member.organizationId, actor.organizationId), eq(member.userId, task.creator),
      )).for("share") : [];
      return { owner: creator?.userId ?? null, admin: creator?.role === "admin", scheduled: true };
    }
    return { owner: null, admin: false, guest: actor[guestOwner] !== undefined };
  }
  const own = await db.query.member.findFirst({ where: { organizationId: actor.organizationId, userId: actor.userId } }).then((row) => row ?? null);
  if (!own) throw new DocError("not_found");
  return { owner: own.userId, admin: own.role === "admin" };
}
// A guest has no member id. Never infer ownership from a null creator, even on an older publication.
async function checkGuestDoc(db: Database, owner: string | null | undefined, doc: typeof tables.doc.$inferSelect) {
  if (owner === undefined) return;
  if (!owner || doc.createdByUserId !== null || (doc.visibility !== "team" && doc.visibility !== "public") ||
      !await db.query.chatStateCache.findFirst({
        where: { keyPrefix: "openwaka:slack-doc:" + doc.organizationId, cacheKey: doc.id,
          value: owner, expiresAt: { gt: new Date() } }, columns: { cacheKey: true },
      })) throw new DocError("not_found");
}

function mayManage(auth: Awaited<ReturnType<typeof authority>>, doc: { createdByUserId: string | null; visibility: string }) {
  if ((auth.scheduled || auth.guest) && doc.visibility !== "team") return false;
  return auth.admin || auth.owner === doc.createdByUserId || !!(auth.scheduled && doc.createdByUserId === null);
}
function prefix(org: string, id: string) { return `${org}/docs/${id}/`; }
function key(org: string, id: string, version: string) { return `${prefix(org, id)}${version}/index.html`; }
function validTitle(title: string) {
  const value = title.trim();
  if (!value || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) throw new DocError("invalid_doc");
  return value;
}
export function validateDocHtml(bytes: Uint8Array, options?: { allowedRuntimeOrigin?: string; format?: DocSourceFormat }) {
  if (options?.format === "html") {
    interactiveSnapshot(bytes);
    return { size: bytes.byteLength, sha256: sha256Hex(bytes) };
  }
  if (!bytes.byteLength || bytes.byteLength > DOC_MAX_BYTES) throw new DocError("invalid_doc");
  let html: string;
  try { html = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw new DocError("invalid_doc"); }
  if (!/<html[\s>]/i.test(html) || !/<\/html\s*>/i.test(html) || html.includes("\0")) throw new DocError("invalid_doc");
  const allowedOrigin = options?.allowedRuntimeOrigin?.replace(/\/+$/, "");
  const trustedRuntimeScript = (value: string) => {
    const trimmed = value.trim();
    if (DOC_RUNTIME_FILES.has(trimmed)) return true;
    return !!allowedOrigin && trimmed.startsWith(`${allowedOrigin}/`) && DOC_RUNTIME_FILES.has(trimmed.slice(allowedOrigin.length));
  };
  // Parse HTML rather than scanning strings: comments and script text are not markup.
  const root = parse(html);
  const external = (value: string) => !/^(?:data:|#|$)/i.test(value.trim());
  // Do not require a closing parenthesis: retrying a failed match at each url( is quadratic.
  const cssExternal = (value: string) => {
    if (/@import\b/i.test(value)) return true;
    for (const match of value.matchAll(/url\(\s*["']?([^"')]*)/gi)) if (external(match[1]!)) return true;
    return false;
  };
  const pending: DefaultTreeAdapterMap["node"][] = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if ("tagName" in node) {
      const attr = (name: string) => node.attrs.find(a => a.name === name)?.value;
      const scriptSrc = node.tagName === "script" ? attr("src") : undefined;
      const isTrustedScript = scriptSrc !== undefined && trustedRuntimeScript(scriptSrc);
      const resource = ["script", "img", "source", "video", "audio", "input", "image", "use"].includes(node.tagName);
      if ((!isTrustedScript && resource && ["src", "href", "poster"].some(name => {
        const value = attr(name);
        if (value === undefined || !external(value)) return false;
        return !(name === "src" && node.tagName === "img" && isHttpsDocImage(value));
      }))
        || (node.tagName === "script" && (!isTrustedScript || node.namespaceURI !== "http://www.w3.org/1999/xhtml" || node.childNodes.length > 0))
        || node.attrs.some(a => /^on/i.test(a.name))
        || (attr("srcset") !== undefined)
        || (["iframe", "object", "embed", "form", "base"].includes(node.tagName))
        || (node.tagName === "link" && /stylesheet|preload|modulepreload/i.test(attr("rel") ?? ""))
        || cssExternal(attr("style") ?? "")
        || (node.tagName === "style" && cssExternal(node.childNodes.map(n => "value" in n ? n.value : "").join("")))) {
        throw new DocError("unsupported_resources");
      }
      if (node.tagName === "template" && "content" in node) pending.push(node.content);
    }
    if ("childNodes" in node) for (const child of node.childNodes) pending.push(child);
  }
  return { size: bytes.byteLength, sha256: sha256Hex(bytes) };
}

function localResource(value: string) {
  return /^(?:data:|#|$)/i.test(value.trim());
}

function checkCss(value: string) {
  // Decode CSS escapes before checking identifiers such as url and import.
  const css = value.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "").replace(/\\([a-f0-9]{1,6})\s?|\\(.)/gi,
    (_, hex, char) => hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : char);
  if (/@import\b/i.test(css)) throw new DocError("unsupported_resources");
  for (const match of css.matchAll(/url\(\s*["']?([^"')]*)/gi)) {
    if (!localResource(match[1]!)) throw new DocError("unsupported_resources");
  }
}

function interactiveSnapshot(bytes: Uint8Array, live = false) {
  if (!bytes.length || bytes.length > DOC_SOURCE_MAX_BYTES) throw new DocError("invalid_doc");
  let html: string;
  try { html = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw new DocError("invalid_doc"); }
  if (html.includes("\0")) throw new DocError("invalid_doc");
  const root = parse(html, { sourceCodeLocationInfo: true });
  const document = root.childNodes.find(n => "tagName" in n && n.tagName === "html");
  if (!document || !("tagName" in document) || !document.sourceCodeLocation?.startTag || !document.sourceCodeLocation.endTag) {
    throw new DocError("invalid_doc");
  }
  const head = document.childNodes.find(n => "tagName" in n && n.tagName === "head");
  if (!head || !("tagName" in head)) throw new DocError("invalid_doc");
  const pending: DefaultTreeAdapterMap["node"][] = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if ("tagName" in node) {
      const tag = node.tagName.toLowerCase();
      const attr = (name: string) => node.attrs.find(a => a.name === name)?.value;
      if (["iframe", "frame", "frameset", "object", "embed", "base", "form"].includes(tag)
        || (tag === "script" && (attr("src") !== undefined || attr("href") !== undefined))
        || (tag === "meta" && attr("http-equiv")?.trim().toLowerCase() === "refresh")
        || (tag === "link" && /\b(stylesheet|preload|modulepreload|prefetch|dns-prefetch|preconnect)\b/i.test(attr("rel") ?? ""))) {
        throw new DocError("unsupported_resources");
      }
      for (const { name, value } of node.attrs) {
        if (name === "style") checkCss(value);
        if (name === "srcset") {
          // A data URL may contain commas inside its payload.
          if (!localResource(value) || /,\s*(?:[a-z][\w+.-]*:|\/\/)/i.test(value.replace(/,\s*data:/gi, ","))) {
            throw new DocError("unsupported_resources");
          }
        }
        if (!["src", "href", "poster", "background", "ping"].includes(name) || localResource(value)) continue;
        if (tag !== "a" || name !== "href" || !/^https?:\/\//i.test(value.trim())) throw new DocError("unsupported_resources");
        node.attrs = node.attrs.filter(a => a.name !== "target" && a.name !== "rel");
        node.attrs.push({ name: "target", value: "_blank" }, { name: "rel", value: "noopener noreferrer" });
      }
      if (tag === "style") checkCss(node.childNodes.map(n => "value" in n ? n.value : "").join(""));
      if ("content" in node) pending.push(node.content);
    }
    if ("childNodes" in node) for (const child of node.childNodes) pending.push(child);
  }
  // A downloaded snapshot can come back as a source: replace its charset and UI kit instead of repeating them.
  head.childNodes = head.childNodes.filter(n => !("tagName" in n && (n.attrs.some(a => a.name === "data-waka-ui-kit") || (n.tagName === "meta" &&
    n.attrs.some(a => a.name === "charset" || (a.name === "http-equiv" && a.value.toLowerCase() === "content-type"))))));
  // Checked as text, because a browser may find a tag where this parser saw none.
  if (live && DOC_DATA_BLOCKED_HTML.test(serialize(root))) throw new DocError("unsupported_resources");
  // The charset stays first for the reader's frame script. The kit precedes author styles and scripts.
  head.childNodes.unshift(...parseFragment(`<meta charset="utf-8">${live ? DOC_DATA_HEAD : ""}${DOC_UI_KIT}`).childNodes);
  try { return Buffer.from(serialize(root)); } catch { throw new DocError("invalid_doc"); }
}

type Doc = typeof tables.doc.$inferSelect;

async function checkSpecificAccess(db: Database, doc: Doc, userId?: string | null, admin = false) {
  if (doc.visibility !== "specific") return;
  if (!userId) throw new DocError("not_found");
  if (admin || userId === doc.createdByUserId) return;
  const organizationId = doc.organizationId;
  const grant = await db.query.docMemberAccess.findFirst({
    where: { docId: doc.id, organizationId, member: { organizationId, userId } },
  });
  if (!grant) throw new DocError("not_found");
}

async function syncDocAccess(tx: Database, doc: Doc, memberIds: string[], grantedByUserId: string) {
  const { organizationId, id: docId } = doc;
  const ids = [...new Set(memberIds)];
  if (ids.some(id => typeof id !== "string" || !id)) throw new DocError("invalid_doc");
  const { member, docMemberAccess: access } = tables;
  const members = ids.length ? await tx.select({ id: member.id, userId: member.userId }).from(member)
    .where(and(eq(member.organizationId, organizationId), inArray(member.id, ids))).for("share") : [];
  if (members.length !== ids.length) throw new DocError("invalid_doc");
  const grants = members.filter(m => m.userId !== doc.createdByUserId).map(m => m.id);
  await tx.delete(access).where(and(eq(access.docId, docId), grants.length ? notInArray(access.memberId, grants) : undefined));
  if (grants.length) await tx.insert(access).values(grants.map(memberId => ({
    organizationId, docId, memberId, grantedByUserId,
  }))).onConflictDoNothing();
}

export async function listDocAccessMembers(actor: DocActor, docId: string) {
  const doc = await authorizeDocEdit(actor, docId);
  if (doc.visibility !== "specific") return [];
  const { member, user, docMemberAccess: access } = tables;
  return database.select({ memberId: member.id, userId: user.id, name: user.name, email: user.email })
    .from(access).innerJoin(member, and(eq(member.id, access.memberId), eq(member.organizationId, access.organizationId)))
    .innerJoin(user, eq(user.id, member.userId)).where(eq(access.docId, docId)).orderBy(user.name, member.id);
}

async function authorizeDocEdit(actor: Publisher, docId: string) {
  const auth = await authority(actor);
  const doc = await database.query.doc.findFirst({ where: { id: docId, organizationId: actor.organizationId } }).then((row) => row ?? null);
  if (!doc) throw new DocError("not_found");
  if (actor.userId === null) await checkGuestDoc(database, actor[guestOwner], doc);
  await checkSpecificAccess(database, doc, actor.teamOnly ? null : actor.userId, auth.admin);
  if (!mayManage(auth, doc)) throw new DocError("forbidden");
  return doc;
}
async function lockDoc(tx: Database, actor: Publisher, id: string) {
  await tx.execute(sql`SELECT id FROM doc WHERE id = ${id} AND "organizationId" = ${actor.organizationId} FOR UPDATE`, "objects");
  const doc = await tx.query.doc.findFirst({ where: { id, organizationId: actor.organizationId } }).then((row) => row ?? null);
  if (!doc) throw new DocError("not_found");
  return doc;
}

async function lockedEdit(tx: Database, actor: Publisher, id: string) {
  const doc = await lockDoc(tx, actor, id);
  const auth = await authority(actor, tx);
  if (actor.userId === null) await checkGuestDoc(tx, actor[guestOwner], doc);
  await checkSpecificAccess(tx, doc, actor.teamOnly ? null : actor.userId, auth.admin);
  if (!mayManage(auth, doc)) throw new DocError("forbidden");
  return { doc, editor: auth.scheduled && doc.createdByUserId === null ? null : auth.owner };
}

async function managed(tx: Database, actor: DocActor, id: string) {
  return (await lockedEdit(tx, actor, id)).doc;
}

const REACH = { specific: 0, team: 1, public: 2 } satisfies Record<DocVisibility, number>;

async function sharedMembers(db: Database, docId: string) {
  return (await db.query.docMemberAccess.findMany({ where: { docId }, columns: { memberId: true } })).map(row => row.memberId);
}

/** Who is signed in to the accounts right now. In a transaction the rows stay locked, so no other sign-in can slip in before it ends. */
async function docDataSignIns(client: Database, sources: readonly DocDataSource[]) {
  const { connection, customApi, mcpServer } = tables;
  const ids = (key: "connectionId" | "customApiId" | "mcpServerId") => [...new Set(sources.flatMap(source => source[key] ?? []))];
  const accounts = await client.select({ id: connection.id, signIn: connection.connectedAccountId }).from(connection)
    .where(inArray(connection.id, ids("connectionId"))).orderBy(connection.id).for("share");
  const apis = await client.select({ id: customApi.id, url: customApi.baseUrl, signIn: customApi.credentialsSealed }).from(customApi)
    .where(inArray(customApi.id, ids("customApiId"))).orderBy(customApi.id).for("share");
  const servers = await client.select({ id: mcpServer.id, url: mcpServer.url, headers: mcpServer.headersCiphertext, oauth: mcpServer.oauthCiphertext }).from(mcpServer)
    .where(inArray(mcpServer.id, ids("mcpServerId"))).orderBy(mcpServer.id).for("share");
  return [
    ...accounts.map(({ id, signIn }) => [id, signIn]),
    ...apis.map(({ id, url, signIn }) => [id, new URL(url).origin, signIn]),
    // A refresh seals the grant again, so the person counts and not the stored text.
    ...servers.map(({ id, url, headers, oauth }) => [id, new URL(url).origin, oauth ? openMcpOAuth(oauth).signedInBy ?? null : headers]),
  ];
}

/** The sources of a version while nobody can replace their accounts' sign-ins. One replaced a moment ago has taken its sources away. */
async function lockedDocDataSources(tx: Database, versionId: string) {
  const sources = await docDataSources(versionId, tx);
  if (!sources.length) return sources;
  await docDataSignIns(tx, sources);
  return docDataSources(versionId, tx);
}

/**
 * What a person confirms before live data is added, changes or reaches more people: these exact sources, read through these
 * sign-ins, and exactly who will see them. `versionId` is null for a new Doc.
 */
export async function docDataConfirmation(versionId: string | null, sources: readonly DocDataSource[], visibility: DocVisibility, memberIds: readonly string[], client: Database = database) {
  return sha256Hex(Buffer.from(JSON.stringify([versionId, docDataFingerprint(sources), await docDataSignIns(client, sources), visibility, visibility === "specific" ? [...new Set(memberIds)].sort() : []])));
}

/** Only the member who approved a personal account may show it to more people. */
export async function requireDocDataConfirmed(tx: Database, actor: Publisher, versionId: string | null, sources: readonly DocDataSource[], visibility: DocVisibility, memberIds: readonly string[], confirmed?: string) {
  if (!sources.length) return;
  const { connection, member } = tables;
  const accounts = sources.flatMap(source => source.connectionId ?? []);
  const personal = accounts.length ? await tx.select({ id: connection.id }).from(connection)
    .where(and(inArray(connection.id, accounts), isNotNull(connection.ownerMemberId))) : [];
  if (personal.length) {
    const [own] = actor.userId ? await tx.select({ id: member.id }).from(member)
      .where(and(eq(member.organizationId, actor.organizationId), eq(member.userId, actor.userId))) : [];
    const ids = new Set(personal.map(row => row.id));
    if (sources.some(source => ids.has(source.connectionId!) && source.memberId !== own?.id)) throw new DocError("data_owner_required");
  }
  if (confirmed !== await docDataConfirmation(versionId, sources, visibility, memberIds, tx)) throw new DocError("data_confirmation_required");
}

/** Upload immutable bytes before committing metadata; unknown commits are never blindly replayed. */
function sourcePath(format?: DocSourceFormat) {
  return format === "app" ? "source.tgz" : format === "html" ? "source.html" : "source.md";
}

/** Persist the resource identity before provisioning. A failed first build can resume at version zero. */
export async function reserveSiteDoc(actor: DocActor, title: string) {
  await authority(actor);
  return database.insert(tables.doc).values({ id: randomUUID(), title: validTitle(title),
    organizationId: actor.organizationId, createdByUserId: actor.userId }).returning().then(([row]) => requireRow(row));
}

type PublicationInput = {
  deploySite?: (doc: Doc, tx: Database) => Promise<Doc | void>;
  actor: Publisher; blobs: BlobStore; bytes: Uint8Array; source: Uint8Array; assets: DocAsset[]; attachments?: DocAttachment[];
  title?: string; docId?: string; createId?: string; expectedVersion?: number; expectedVisibility?: DocVisibility;
  sourceFormat?: DocSourceFormat; visibility?: "team" | "specific"; sharedMemberIds?: string[];
  forceVersion?: boolean; allowedRuntimeOrigin?: string;
  /** Live data of an HTML Doc. Omit to keep the current version's sources. Adding or changing them needs `confirmData`. */
  data?: DocDataSource[];
  confirmData?: string;
  restoredVersionId?: string;
};
export async function publishDoc(input: PublicationInput) {
  if (input.sourceFormat === "app" && (!input.deploySite || !input.docId || !input.actor.userId || input.assets.length || input.attachments?.length))
    throw new DocError("site_publish_required");
  if (input.sourceFormat === "html") {
    if (input.assets.length || !Buffer.from(input.source).equals(input.bytes)) throw new DocError("invalid_doc");
    let live = !!input.data?.length;
    if (!input.data && input.docId) {
      const base = await database.query.docVersion.findFirst({ where: { docId: input.docId, number: input.expectedVersion }, columns: { id: true } });
      live = !!base && (await docDataSources(base.id)).length > 0;
    }
    const bytes = interactiveSnapshot(input.source, live);
    input = { ...input, bytes };
  } else if (input.sourceFormat !== "app") {
    if (input.data?.length) throw new DocError("invalid_doc");
    input = { ...input, data: [] };
  }
  let sourceSha256: string;
  try { sourceSha256 = docSourceFingerprint(input.source, input.assets, input.attachments ?? [], input.sourceFormat); } catch { throw new DocError("invalid_doc"); }
  const meta = input.sourceFormat === "html" ? { size: input.bytes.length, sha256: sha256Hex(input.bytes) }
    : validateDocHtml(input.bytes, { allowedRuntimeOrigin: input.allowedRuntimeOrigin });
  return publishValidatedDoc(input, { ...meta, sourceSha256 });
}
async function publishValidatedDoc(input: PublicationInput, meta: { size: number; sha256: string; sourceSha256: string }) {
  const updating = input.docId !== undefined;
  if ((input.visibility !== undefined && (updating || !["team", "specific"].includes(input.visibility)))
    || (input.visibility === "specific" && (!input.actor.userId || input.actor.teamOnly))
    || (input.sharedMemberIds !== undefined && (input.visibility !== "specific" || !Array.isArray(input.sharedMemberIds)))) {
    throw new DocError("invalid_doc");
  }
  if (updating
    ? (!input.docId || input.createId !== undefined || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion! < (input.sourceFormat === "app" ? 0 : 1) || input.title !== undefined
      || (input.expectedVisibility !== undefined && !["team", "specific", "public"].includes(input.expectedVisibility)))
    : (input.expectedVersion !== undefined || input.expectedVisibility !== undefined || typeof input.title !== "string" || (input.createId !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(input.createId)))) {
    throw new DocError("invalid_doc");
  }
  const title = updating ? undefined : validTitle(input.title!);
  if (updating) {
    await authorizeDocEdit(input.actor, input.docId!);
  } else {
    await authority(input.actor);
  }
  const id = updating ? input.docId! : (input.createId ?? randomUUID()), versionId = randomUUID();
  const objectKey = key(input.actor.organizationId, id, versionId);
  const objects = input.blobs.objects();
  const versionPrefix = objectKey.slice(0, -"index.html".length);
  const uploads = [
    { path: "index.html", bytes: input.bytes },
    { path: sourcePath(input.sourceFormat), bytes: input.source },
    ...input.assets,
    ...(input.attachments ?? []),
  ];
  const uploadedKeys = uploads.map(a => versionPrefix + a.path);
  try {
    for (const asset of uploads) await objects.put(versionPrefix + asset.path, asset.bytes, { metadata: { sha256: sha256Hex(asset.bytes) } });
    const result = await transaction(async tx => {
      const edit = updating ? await lockedEdit(tx, input.actor, id) : undefined;
      const doc = edit ? edit.doc : await tx
          .insert(tables.doc)
          .values({
            id,
            organizationId: input.actor.organizationId,
            createdByUserId: input.actor.userId,
            title: title!,
            visibility: input.visibility,
          })
          .returning()
          .then(([row]) => requireRow(row));
      if (!updating) {
        await authority(input.actor, tx);
        if (input.actor.userId === null && input.actor[guestOwner]) {
          // Commit provenance together with the Doc. Expired or missing provenance grants no access.
          await tx.insert(tables.chatStateCache).values({
            keyPrefix: "openwaka:slack-doc:" + doc.organizationId, cacheKey: id, value: input.actor[guestOwner],
            expiresAt: new Date(Date.now() + 180 * 86_400_000),
          });
        }
        if (input.sharedMemberIds) await syncDocAccess(tx, doc, input.sharedMemberIds, input.actor.userId!);
      }
      const latest = await tx.query.docVersion.findFirst({ where: { docId: id }, orderBy: { number: "desc" } }).then((row) => row ?? null);
      if (latest && (latest.sourceFormat === "app") !== (input.sourceFormat === "app")) throw new DocError("site_publish_required");
      if (updating && (latest?.number ?? 0) !== input.expectedVersion) throw new DocError("version_conflict");
      if (updating && input.expectedVisibility !== undefined && doc.visibility !== input.expectedVisibility) throw new DocError("visibility_conflict");
      const current = latest ? await lockedDocDataSources(tx, latest.id) : [];
      const data = input.data ?? current;
      const dataChange = docDataFingerprint(data) === docDataFingerprint(current) ? null : !current.length ? "added" as const : data.length ? "changed" as const : "removed" as const;
      if (dataChange) {
        await requireDocDataConfirmed(tx, input.actor, input.restoredVersionId ?? latest?.id ?? null, data, doc.visibility, await sharedMembers(tx, id), input.confirmData);
      }
      if (latest && latest.sourceSha256 === meta.sourceSha256 && !dataChange && !input.forceVersion) return { doc, version: latest, changed: false, dataChange };
      let publishedDoc = doc;
      if (input.sourceFormat === "app") {
        if (doc.visibility === "public") throw new DocError("site_requires_sign_in");
        publishedDoc = (await input.deploySite!(doc, tx)) ?? doc;
      }
      const version = await tx
        .insert(tables.docVersion)
        .values({
          id: versionId,
          docId: id,
          number: (latest?.number ?? 0) + 1,
          ...meta,
          sourceFormat: input.sourceFormat,
          createdByUserId: edit ? edit.editor : input.actor.userId,
        })
        .returning()
        .then(([row]) => requireRow(row));
      await saveDocDataSources(tx, versionId, data, latest?.id);
      return { doc: publishedDoc, version, changed: true, dataChange };
    }, input.deploySite ? { timeout: 600_000 } : undefined);
    if (!result.changed) await objects.deleteMany(uploadedKeys).catch(() => {});
    return result;
  } catch (error) {
    // Only domain failures prove the transaction rolled back. An unknown commit may become visible later.
    if (error instanceof DocError) await objects.deleteMany(uploadedKeys).catch(() => {});
    throw error;
  }
}
export async function listDocs(actor: Publisher | ReturnType<typeof teamDocReader>, options: { query?: string; offset?: number; limit?: number; sort?: string; visibility?: string; creator?: string } = {}) {
  if (guestOwner in actor && actor[guestOwner] !== undefined) throw new DocError("not_found");
  const auth = actor.userId !== null || teamPublish in actor ? await authority(actor) : null;
  if (actor.userId === null && !actor[teamRead]) throw new DocError("not_found");
  const offset = options.offset ?? 0, limit = options.limit ?? 30;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || (options.query?.length ?? 0) > 200
    || (options.sort !== undefined && !["created", "updated"].includes(options.sort))
    || (options.visibility !== undefined && !["team", "specific", "public"].includes(options.visibility))) throw new DocError("invalid_doc");
  const { organizationId } = actor;
  const userId = actor.teamOnly ? null : actor.userId;
  // Apply the same predicate before pagination, counts, and creator facets. A team task
  // may have an admin creator but never inherits that person's private reading rights.
  const visible: Where<"doc"> = { organizationId, versions: { number: { gt: 0 } }, ...(userId && auth?.admin ? {} : {
    OR: [
      { visibility: { ne: "specific" } },
      ...(userId ? [{ createdByUserId: userId }, { memberAccess: { organizationId, member: { organizationId, userId } } }] : []),
    ],
  }) };
  const where: Where<"doc"> = { ...visible,
    ...(options.query ? { title: { ilike: "%" + options.query.replace(/[\\%_]/g, "\\$&") + "%" } } : {}),
    ...(options.visibility ? { visibility: options.visibility as DocVisibility } : {}),
    ...(options.creator ? { createdByUserId: options.creator === "deleted" ? { isNull: true } : options.creator } : {}) };
  // The latest publication time is derived from versions, never persisted twice.
  const ordered = options.sort === "updated" ? await database.execute<{ id: string }>(sql`
    SELECT doc.id FROM doc JOIN doc_version v ON v."docId" = doc.id
    WHERE ${whereSql("doc", where)}
    GROUP BY doc.id ORDER BY max(v."createdAt") DESC, doc.id DESC OFFSET ${offset} LIMIT ${limit + 1}`, "objects") : null;
  const [rows, total, creators] = await Promise.all([
    database.query.doc.findMany({
      where: ordered ? { ...where, id: { in: ordered.map((d) => d.id) } } : where,
      orderBy: { createdAt: "desc", id: "desc" },
      ...(ordered ? {} : { offset, limit: limit + 1 }),
      with: { creator: { columns: { name: true } }, versions: { orderBy: { number: "desc" }, limit: 1 } },
    }),
    database.$count(tables.doc, whereSql("doc", where)),
    database.selectDistinct({ id: tables.doc.createdByUserId, name: tables.user.name }).from(tables.doc).leftJoin(tables.user, eq(tables.doc.createdByUserId, tables.user.id)).where(whereSql("doc", visible)),
  ]);
  if (ordered) { const positions = new Map(ordered.map((d, i) => [d.id, i])); rows.sort((a, b) => positions.get(a.id)! - positions.get(b.id)!); }
  const live = await liveDocVersions(rows.flatMap(({ versions }) => versions[0]?.id ?? []));
  return { items: rows.slice(0, limit).map(({ versions, creator, ...doc }) => ({ ...doc, kind: docKind(live.has(versions[0]?.id ?? ""), versions[0]?.sourceFormat), creatorName: creator?.name ?? null, canManage: !!auth && mayManage(auth, doc), version: versions[0] ?? null })),
    nextOffset: (ordered?.length ?? rows.length) > limit ? offset + limit : null, total,
    creators: creators.map(d => ({ id: d.id ?? "deleted", name: d.name })) };
}
export async function readDoc(input: { teamOnly?: boolean; [teamRead]?: true; [teamPublish]?: true; [teamTask]?: ScheduledEdit; [guestOwner]?: string | null; docId: string; userId?: string | null; version?: number; organizationId?: string }) {
  const doc = await database.query.doc.findFirst({ where: { id: input.docId } }).then((row) => row ?? null);
  if (!doc || (input.organizationId && doc.organizationId !== input.organizationId)) throw new DocError("not_found");
  await checkGuestDoc(database, input[guestOwner], doc);
  const member = input.userId ? await database.query.member.findFirst({ where: { organizationId: doc.organizationId, userId: input.userId } }).then((row) => row ?? null) : null;
  const teamReader = input[teamRead] && input.organizationId === doc.organizationId && input.userId === null;
  if (!member && !teamReader && (input.organizationId || doc.visibility !== "public" || input.version !== undefined)) throw new DocError("not_found");
  await checkSpecificAccess(database, doc, input.teamOnly ? null : member?.userId, member?.role === "admin");
  if (input.version !== undefined && (!Number.isSafeInteger(input.version) || input.version < 1)) throw new DocError("invalid_doc");
  const current = await database.query.docVersion.findFirst({ where: { docId: doc.id }, orderBy: { number: "desc" } }).then((row) => row ?? null);
  const version = input.version === undefined || input.version === current?.number ? current
    : await database.query.docVersion.findFirst({ where: { docId: doc.id, number: input.version } }).then((row) => row ?? null);
  if (!version || !current) throw new DocError("not_found");
  const auth = member ? await authority({ organizationId: doc.organizationId, userId: member.userId })
    : teamReader && input[teamPublish] ? await authority(teamDocPublisher(doc.organizationId, input[teamTask], input[guestOwner])) : null;
  return { doc, version, sourceFormat: version.sourceFormat, currentVersion: current.number, currentVersionId: current.id, member: Boolean(member), canManage: !!auth && mayManage(auth, doc) };
}
type DocHtmlInput = Parameters<typeof readDoc>[0] & { blobs: BlobStore; snapshot?: string };

async function readDocHtmlVersion(input: DocHtmlInput) {
  const found = await readDoc(input);
  if (input.snapshot !== undefined && found.version.sourceSha256 !== input.snapshot) throw new DocError("not_found");
  return found;
}

export async function openDocHtml(input: DocHtmlInput & { signal?: AbortSignal }) {
  const found = await readDocHtmlVersion(input);
  const object = await input.blobs.objects().openStream(key(found.doc.organizationId, found.doc.id, found.version.id), input.signal);
  if (!object || object.size !== found.version.size) {
    await object?.body.cancel();
    throw new DocError("missing_file");
  }
  return { ...found, body: object.body };
}

async function verifiedDocHtml(blobs: BlobStore, found: Awaited<ReturnType<typeof readDoc>>) {
  const stored = await blobs.objects().get(key(found.doc.organizationId, found.doc.id, found.version.id));
  if (!stored || stored.bytes.byteLength !== found.version.size || sha256Hex(stored.bytes) !== found.version.sha256) throw new DocError("missing_file");
  return stored.bytes;
}

export async function readDocHtml(input: DocHtmlInput) {
  const found = await readDocHtmlVersion(input);
  return { ...found, bytes: await verifiedDocHtml(input.blobs, found) };
}

export async function readDocPdf(input: DocHtmlInput, render: (html: Uint8Array, format: DocSourceFormat) => Promise<Uint8Array>,
  data: (found: Awaited<ReturnType<typeof readDoc>>) => Promise<Record<string, DocDataView> | null> = async () => null) {
  const found = await readDocHtmlVersion(input);
  const { blobs } = input;
  if (found.sourceFormat === "app") throw new DocError("site_pdf_unsupported");
  // A stored PDF would keep rows after their source stops, so live Docs are rendered every time.
  const views = await data(found);
  if (views) return { ...found, bytes: await render(withDocData(await verifiedDocHtml(blobs, found), views), found.version.sourceFormat) };
  const objects = blobs.objects();
  // Published artifacts live outside the team and member filesystem prefixes.
  const pdfKey = `${prefix(found.doc.organizationId, found.doc.id)}${found.version.id}/index.pdf`;
  const cached = await objects.get(pdfKey);
  if (cached) return { ...found, bytes: cached.bytes };
  const bytes = await render(await verifiedDocHtml(blobs, found), found.version.sourceFormat);
  await objects.put(pdfKey, bytes, { contentType: "application/pdf" });
  return { ...found, bytes };
}
async function readVerifiedVersionSource(
  blobs: BlobStore,
  target: { organizationId: string; docId: string; versionId: string; sourceSha256: string; sourceFormat: DocSourceFormat },
) {
  const objects = blobs.objects();
  const base = key(target.organizationId, target.docId, target.versionId).replace(/index\.html$/, "");
  const readBounded = async (path: string, max: number) => {
    const meta = await objects.head(base + path);
    if (!meta || meta.size <= 0 || meta.size > max) throw new DocError("missing_file");
    const stored = await objects.get(base + path);
    if (!stored || stored.bytes.byteLength !== meta.size || stored.bytes.byteLength > max) throw new DocError("missing_file");
    return stored.bytes;
  };
  const source = await readBounded(sourcePath(target.sourceFormat), DOC_SOURCE_MAX_BYTES);
  const assets: DocAsset[] = [];
  let remaining = DOC_ASSET_MAX_BYTES;
  for await (const item of objects.list(base + "assets/", { limit: DOC_MAX_ASSETS + 1 })) {
    const path = item.key.slice(base.length);
    if (assets.length >= DOC_MAX_ASSETS || !DOC_ASSET_PATH.test(path) || item.size > remaining) throw new DocError("missing_file");
    const bytes = await readBounded(path, remaining);
    remaining -= bytes.byteLength;
    assets.push({ path, bytes });
  }
  const attachments: DocAttachment[] = [];
  let attachmentRemaining = DOC_ATTACHMENT_MAX_BYTES;
  for await (const item of objects.list(base + "attachments/", { limit: DOC_MAX_ATTACHMENTS + 1 })) {
    const path = item.key.slice(base.length);
    if (attachments.length >= DOC_MAX_ATTACHMENTS || !isValidDocAttachmentPath(path) || item.size > attachmentRemaining) throw new DocError("missing_file");
    const bytes = await readBounded(path, attachmentRemaining);
    attachmentRemaining -= bytes.byteLength;
    attachments.push({ path, bytes });
  }
  attachments.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  try { if (docSourceFingerprint(source, assets, attachments, target.sourceFormat) !== target.sourceSha256) throw new Error("corrupt"); }
  catch { throw new DocError("missing_file"); }
  return { source, assets, attachments };
}
/** Source drafts require team access even when the rendered snapshot is public. */
export async function readDocSource(input: Parameters<typeof readDocHtml>[0]) {
  const found = await readDoc(input);
  if (!found.member && !input[teamRead]) throw new DocError("not_found");
  const verified = await readVerifiedVersionSource(input.blobs, {
    organizationId: found.doc.organizationId,
    docId: found.doc.id,
    versionId: found.version.id,
    sourceSha256: found.version.sourceSha256,
    sourceFormat: found.version.sourceFormat,
  });
  return { ...found, ...verified, text: found.sourceFormat === "app" ? "" : new TextDecoder().decode(verified.source), format: found.version.sourceFormat };
}
/**
 * Reuses centralized edit authorization before carrying forward attachments on an omitted-attachments update:
 * checks input validity, org membership/existence (`not_found`), manage authority (`forbidden`, even for
 * nonexistent/stale `expectedVersion`), and latest version match (`version_conflict`) before reading blobs.
 */
export async function readDocCarryForwardAttachments(input: {
  actor: Publisher;
  docId: string;
  expectedVersion?: number;
  title?: string;
  blobs: BlobStore;
}) {
  if (!input.docId || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion! < 1 || input.title !== undefined) {
    throw new DocError("invalid_doc");
  }
  const doc = await authorizeDocEdit(input.actor, input.docId);
  const latest = await database.query.docVersion.findFirst({ where: { docId: doc.id }, orderBy: { number: "desc" } }).then((row) => row ?? null);
  if (!latest || latest.number !== input.expectedVersion) throw new DocError("version_conflict");
  const verified = await readVerifiedVersionSource(input.blobs, {
    organizationId: doc.organizationId,
    docId: doc.id,
    versionId: latest.id,
    sourceSha256: latest.sourceSha256,
    sourceFormat: latest.sourceFormat,
  });
  return { doc, version: latest, attachments: verified.attachments };
}
export async function listDocVersionAttachments(
  blobs: BlobStore,
  target: { organizationId: string; docId: string; versionId: string },
): Promise<DocAttachmentMeta[]> {
  const base = key(target.organizationId, target.docId, target.versionId).replace(/index\.html$/, "");
  const attachments: DocAttachmentMeta[] = [];
  for await (const item of blobs.objects().list(base + "attachments/", { limit: DOC_MAX_ATTACHMENTS + 1 })) {
    const rel = item.key.slice(base.length);
    if (attachments.length >= DOC_MAX_ATTACHMENTS || !isValidDocAttachmentPath(rel) || item.size <= 0 || item.size > DOC_ATTACHMENT_MAX_BYTES) {
      throw new DocError("missing_file");
    }
    attachments.push({ name: rel.slice("attachments/".length), size: item.size });
  }
  attachments.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return attachments;
}
export async function listDocAttachments(input: Parameters<typeof readDoc>[0] & { blobs: BlobStore }): Promise<DocAttachmentMeta[]> {
  const found = await readDoc(input);
  return listDocVersionAttachments(input.blobs, {
    organizationId: found.doc.organizationId,
    docId: found.doc.id,
    versionId: found.version.id,
  });
}
export async function openDocAttachment(input: Parameters<typeof readDoc>[0] & { name: string; snapshot?: string; blobs: BlobStore; signal?: AbortSignal }) {
  if (!isValidDocAttachmentName(input.name)) throw new DocError("invalid_doc");
  if (input.snapshot !== undefined && !DOC_SNAPSHOT_SHA256.test(input.snapshot)) throw new DocError("invalid_doc");
  const found = await readDoc(input);
  let targetVersion = found.version;
  if (input.snapshot !== undefined && found.version.sourceSha256 !== input.snapshot) {
    // Public anonymous readers may only download from the current latest snapshot; if the open page became stale, deny with 404.
    if (!found.member || input.version !== undefined) throw new DocError("not_found");
    const matched = await database.query.docVersion
      .findFirst({ where: { docId: found.doc.id, sourceSha256: input.snapshot }, orderBy: { number: "desc" } })
      .then((row) => row ?? null);
    if (!matched) throw new DocError("not_found");
    targetVersion = matched;
  }
  const base = key(found.doc.organizationId, found.doc.id, targetVersion.id).replace(/index\.html$/, "");
  const object = await input.blobs.objects().openStream(`${base}attachments/${input.name}`, input.signal);
  if (!object) throw new DocError("not_found");
  if (typeof object.size !== "number" || object.size <= 0 || object.size > DOC_ATTACHMENT_MAX_BYTES) {
    await object.body.cancel();
    throw new DocError("missing_file");
  }
  return { ...found, version: targetVersion, name: input.name, size: object.size, body: object.body };
}
export async function listDocVersions(actor: DocActor, docId: string) {
  await readDoc({ ...actor, docId });
  return database.query.docVersion.findMany({ where: { docId }, orderBy: { number: "desc" }, with: { publisher: { columns: { name: true } } } });
}
/** Publish the entire reviewed set atomically. Cleanup can only touch unchanged originals. */
export async function applyDocReview(
  actor: DocActor, snapshots: { id: string; version: number; title: string; visibility: string }[],
  action: "publish" | "rollback" | "discard",
) {
  return transaction(async tx => {
    const changed: string[] = [];
    // All Doc writers lock the parent before checking versions. Take locks in stable order.
    for (const snapshot of [...snapshots].sort((a, b) => a.id.localeCompare(b.id))) {
      const doc = action === "publish" ? await managed(tx, actor, snapshot.id)
        : await lockDoc(tx, actor, snapshot.id).catch(error => {
          if (error instanceof DocError && error.code === "not_found") return null;
          throw error;
        });
      const latest = doc && await tx.query.docVersion.findFirst({
        where: { docId: doc.id }, orderBy: { number: "desc" }, columns: { id: true, number: true, sourceFormat: true },
      });
      if (!doc || !latest || latest.sourceFormat === "app" || doc.createdByUserId !== actor.userId || snapshot.visibility !== "team" ||
          doc.visibility !== (action === "rollback" ? "public" : "team") ||
          doc.title !== snapshot.title || latest.number !== snapshot.version) {
        if (action === "publish") throw new DocError("version_conflict");
        continue;
      }
      if (action === "publish") await requireDocDataConfirmed(tx, actor, latest.id, await docDataSources(latest.id, tx), "public", []);
      if (action === "discard") await tx.delete(tables.doc).where(eq(tables.doc.id, doc.id));
      else await tx.update(tables.doc).set({ visibility: action === "publish" ? "public" : "team" }).where(eq(tables.doc.id, doc.id));
      changed.push(doc.id);
    }
    return changed;
  });
}

type DocPatch = {
  title?: string; visibility?: DocVisibility; sharedMemberIds?: string[]; confirmData?: string;
  /** Who could open the Doc when the change was reviewed. Anything else by now is a `version_conflict`. */
  reviewed?: { visibility: DocVisibility; memberIds: string[]; currentVersionId?: string };
};

export async function updateDoc(actor: DocActor, docId: string, patch: DocPatch) {
  return (await updateDocWithPreviousVisibility(actor, docId, patch)).doc;
}
export async function updateDocWithPreviousVisibility(actor: DocActor, docId: string, patch: DocPatch, syncSite?: (doc: Doc, tx: Database) => Promise<void>) {
  if (patch.title === undefined && patch.visibility === undefined && patch.sharedMemberIds === undefined) throw new DocError("invalid_doc");
  const title = patch.title === undefined ? undefined : validTitle(patch.title);
  if (patch.visibility !== undefined && !["team", "specific", "public"].includes(patch.visibility)) throw new DocError("invalid_doc");
  return transaction(async tx => {
    const previous = await managed(tx, actor, docId);
    if (patch.reviewed && JSON.stringify([previous.visibility, (await sharedMembers(tx, docId)).sort()]) !==
      JSON.stringify([patch.reviewed.visibility, [...patch.reviewed.memberIds].sort()])) throw new DocError("version_conflict");
    const visibility = patch.visibility ?? previous.visibility;
    if (patch.sharedMemberIds !== undefined && (visibility !== "specific" || !Array.isArray(patch.sharedMemberIds))) {
      throw new DocError("invalid_doc");
    }
    const granted = previous.visibility === "specific" && patch.sharedMemberIds ? await sharedMembers(tx, docId) : [];
    const sync = (visibility !== previous.visibility || patch.sharedMemberIds !== undefined)
      && await tx.query.docVersion.findFirst({ where: { docId, sourceFormat: "app" }, columns: { id: true } });
    if (sync && visibility === "public") throw new DocError("site_requires_sign_in");
    if (REACH[visibility] > REACH[previous.visibility]
      || (visibility === previous.visibility && patch.sharedMemberIds?.some(id => !granted.includes(id)))) {
      const latest = await tx.query.docVersion.findFirst({ where: { docId }, orderBy: { number: "desc" }, columns: { id: true } });
      if (patch.reviewed?.currentVersionId && latest?.id !== patch.reviewed.currentVersionId) throw new DocError("version_conflict");
      if (latest) await requireDocDataConfirmed(tx, actor, latest.id, await docDataSources(latest.id, tx), visibility, patch.sharedMemberIds ?? [], patch.confirmData);
    }
    if (patch.sharedMemberIds !== undefined || (previous.visibility === "specific" && visibility !== "specific")) {
      await syncDocAccess(tx, previous, patch.sharedMemberIds ?? [], actor.userId);
    }
    const [row] = await tx.update(tables.doc).set({ title, visibility }).where(eq(tables.doc.id, docId)).returning();
    if (sync) {
      if (!syncSite) throw new DocError("site_publish_required");
      await syncSite(requireRow(row), tx);
    }
    return { doc: requireRow(row), previousVisibility: previous.visibility };
  }, syncSite ? { timeout: 60_000 } : undefined);
}
export async function restoreDoc(actor: DocActor, docId: string, version: number, expectedVersion: number, blobs: BlobStore, confirmData?: string,
  redeploy?: (source: Uint8Array, restored: { data: DocDataSource[]; restoredVersionId: string }) => ReturnType<typeof publishDoc>) {
  const source = await readDocSource({ ...actor, docId, version, blobs });
  if (!source.canManage) throw new DocError("forbidden");
  if (source.format === "app") {
    if (!redeploy) throw new DocError("site_publish_required");
    return redeploy(source.source, { data: await docDataSources(source.version.id), restoredVersionId: source.version.id });
  }
  const html = await readDocHtml({ ...actor, docId, version, blobs });
  // Restore the verified immutable snapshot even if publication preflight rules have since changed.
  return publishValidatedDoc({ actor, blobs, docId, expectedVersion, bytes: html.bytes, source: source.source, sourceFormat: source.format, assets: source.assets, attachments: source.attachments, forceVersion: true,
    data: await docDataSources(source.version.id), restoredVersionId: source.version.id, confirmData }, { size: source.version.size, sha256: source.version.sha256, sourceSha256: source.version.sourceSha256 });
}
export async function deleteDoc(actor: DocActor, docId: string, blobs: BlobStore, confirmed?: { title: string; visibility: string },
  removeSite?: (doc: Doc) => Promise<void>) {
  const memoryKeys = await transaction(async tx => {
    let memory: string[] = [];
    const doc = await managed(tx, actor, docId);
    if (confirmed && doc.visibility !== confirmed.visibility) throw new DocError("visibility_conflict");
    if (confirmed && doc.title !== confirmed.title) throw new DocError("version_conflict");
    const version = await tx.query.docVersion.findFirst({ where: { docId }, columns: { sourceFormat: true } });
    if (!version || version.sourceFormat === "app") {
      if (!removeSite) throw new DocError("site_removal_failed_retry");
      await removeSite(doc);
      // Capture any added agent handlers before removing their source by cascade.
      memory = webhookMemoryKeys(doc.organizationId, await webhookTargets(doc.organizationId, tx,
        eq(tables.eventHandler.sourceId, `site_${doc.id}`)));
      await tx.delete(tables.eventSource).where(and(eq(tables.eventSource.organizationId, doc.organizationId), eq(tables.eventSource.id, `site_${doc.id}`)));
    }
    await tx.delete(tables.doc).where(eq(tables.doc.id, docId)).returning().then(([row]) => requireRow(row));
    return memory;
  }, removeSite ? { timeout: 120_000 } : undefined);
  try {
    if (memoryKeys.length) await deleteObjectKeys(blobs.objects(), memoryKeys);
    let keys: string[] = [];
    for await (const object of blobs.objects().list(prefix(actor.organizationId, docId))) {
      keys.push(object.key);
      if (keys.length >= 256) { await blobs.objects().deleteMany(keys); keys = []; }
    }
    await blobs.objects().deleteMany(keys);
    return { deleted: true, cleanupPending: false };
  } catch { return { deleted: true, cleanupPending: true }; }
}

/**
 * Collect doc-owned bytes after doc/team deletion or interrupted publication.
 * A 24-hour grace exceeds the two-hour turn limit, so an upload not yet committed is not collected.
 * No state table is needed: immutable keys carry the version ID and its FK determines retention.
 */
export async function pruneDocArtifacts(blobs: BlobStore, options: { now?: Date; signal?: AbortSignal } = {}) {
  const objects = blobs.objects();
  const cutoff = (options.now ?? new Date()).getTime() - 24 * 60 * 60 * 1000;
  let removed = 0;
  const roots = await objects.listDirectory("");
  for (const root of roots.prefixes) {
    if (options.signal?.aborted) break;
    // List only the doc namespace, never traverse personal workspaces or skill blobs.
    const organizationId = root.slice(0, -1);
    const pending: { key: string; docId: string; versionId: string; expiredPart: boolean }[] = [];
    async function flush() {
      if (!pending.length || options.signal?.aborted) return;
      const live = await database.query.docVersion.findMany({
        where: { id: { in: [...new Set(pending.map((item) => item.versionId))] }, doc: { organizationId } },
        columns: { id: true, docId: true },
      });
      const docByVersion = new Map(live.map((version) => [version.id, version.docId]));
      const orphanKeys = pending.filter((item) => item.expiredPart || docByVersion.get(item.versionId) !== item.docId).map((item) => item.key);
      if (orphanKeys.length) await objects.deleteMany(orphanKeys);
      removed += orphanKeys.length;
      pending.length = 0;
    }
    for await (const object of objects.list(`${root}docs/`)) {
      if (options.signal?.aborted) return { removed };
      if (object.mtime.getTime() > cutoff) continue;
      const relative = object.key.slice(`${root}docs/`.length).split("/");
      const subPath = relative.slice(2).join("/");
      // Site uploads share the first version's lifetime. Only unfinished parts expire while it exists.
      const expiredPart = /^site-parts\/[a-f0-9]{64}\/[a-f0-9]{64}\/\d+$/.test(subPath);
      if (!expiredPart && !(relative.length === 3 && ["index.html", "index.pdf", "source.md", "source.html", "source.tgz"].includes(relative[2]!))
        && !(relative.length === 4 && (DOC_ASSET_PATH.test(subPath) || isValidDocAttachmentPath(subPath) || /^site-files\/[a-f0-9]{64}$/.test(subPath)))) continue;
      const [docId, versionId] = relative;
      pending.push({ key: object.key, docId: docId!, versionId: versionId!, expiredPart });
      // Bound both the database query and the retained listing buffer.
      if (pending.length >= 256) await flush();
    }
    await flush();
  }
  return { removed };
}
