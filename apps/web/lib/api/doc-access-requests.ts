import { db, DOC_REQUEST_PREFIX, DOC_REQUEST_SENT_PREFIX, DocError, listDocAccessMembers, readDoc, tables, type DocActor } from "@waka/db";
import { and, eq, gt, lt, or, sql } from "drizzle-orm";

import { captureProductEvent } from "@/lib/analytics/product-server";
import type { ActivityRequests, ReceivedDocRequest, SentDocRequest } from "../activity";
import { isPlaceholderEmail } from "../auth/placeholder-email";
import type { DocRequestAnswer, DocRequestNames, DocRequestState } from "@waka/protocol/doc-access-copy";
import type { DocAccessRequest } from "@waka/protocol/web-chat";
import { manageDoc } from "./docs-api";
import { isOrgAdminRole } from "./org-role";

/**
 * A teammate's request to open a Doc. One expiring `chat_state_cache` row per person and Doc limits repeats and holds the
 * answer. It never grants anything: who can open a Doc is read again each time, and access is given like in Share.
 */
const cache = tables.chatStateCache;
/** For each member in 24 hours. */
const REQUESTS_A_DAY = 10;

const rowOf = ({ docId, memberId }: DocAccessRequest) => and(eq(cache.keyPrefix, DOC_REQUEST_PREFIX + memberId), eq(cache.cacheKey, docId));

function gone(error: unknown) {
  if (error instanceof DocError) return null;
  throw error;
}

const readable = (docId: string, userId: string) => readDoc({ docId, userId }).catch(gone);
/** Whether this person can open the Doc now. */
export const canOpenDoc = async (docId: string, userId: string) => await readable(docId, userId) !== null;
/** Whether this person may share the Doc now. */
export const canShareDoc = async (docId: string, userId: string) => (await readable(docId, userId))?.canManage ?? false;

/** Takes the person's one request for this Doc. False while one is open, was declined or was just allowed, and after ten in a day. */
export async function claimDocRequest({ docId, memberId }: DocAccessRequest): Promise<boolean> {
  const keyPrefix = DOC_REQUEST_PREFIX + memberId;
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${keyPrefix}, 0))`);
    const today = await tx.$count(cache, and(eq(cache.keyPrefix, keyPrefix), gt(cache.expiresAt, sql`now() + interval '13 days'`)));
    if (today >= REQUESTS_A_DAY) return false;
    const row = { value: "open", expiresAt: sql`now() + interval '14 days'` };
    const claimed = await tx.insert(cache).values({ keyPrefix, cacheKey: docId, ...row }).onConflictDoUpdate({
      target: [cache.keyPrefix, cache.cacheKey], set: row,
      // Someone who was let in and asks again lost the access since. A fresh answer may still be on its way into the Doc.
      setWhere: or(and(eq(cache.value, "allowed"), lt(cache.updatedAt, sql`now() - interval '2 minutes'`)), sql`${cache.expiresAt} <= now()`),
    }).returning({ docId: cache.cacheKey });
    return claimed.length > 0;
  });
}

/** Lets the person ask again. */
export async function dropDocRequest(request: DocAccessRequest) {
  await db.delete(cache).where(rowOf(request));
}

/**
 * Records that a signed-in user asked for `docId`, before looking up whether any Doc exists.
 * Uses its own per-user prefix so the requester's Sent list never leaks whether a Doc exists, belongs to
 * another team, or was declined. Keeps the first timestamp until expiry so a refusal cannot alter order or time.
 */
export async function recordSentDocRequest(userId: string, docId: string, now = new Date()): Promise<boolean> {
  const keyPrefix = DOC_REQUEST_SENT_PREFIX + userId;
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${keyPrefix}, 0))`);
    const today = await tx.$count(cache, and(eq(cache.keyPrefix, keyPrefix), gt(cache.expiresAt, sql`now() + interval '13 days'`)));
    if (today >= REQUESTS_A_DAY) return false;
    const row = { value: JSON.stringify({ requestedAt: now.toISOString() }), expiresAt: sql`now() + interval '14 days'`, updatedAt: sql`now()` };
    const saved = await tx.insert(cache).values({ keyPrefix, cacheKey: docId, ...row }).onConflictDoUpdate({
      target: [cache.keyPrefix, cache.cacheKey], set: row, setWhere: sql`${cache.expiresAt} <= now()`,
    }).returning({ docId: cache.cacheKey });
    return saved.length > 0;
  });
}

const requesterOf = (organizationId: string, memberId: string) => db.query.member.findFirst({
  where: { id: memberId, organizationId }, columns: { userId: true }, with: { user: { columns: { name: true, email: true } } },
});
type Requester = Awaited<ReturnType<typeof requesterOf>>;

/** What a card can say now. The stored answer alone could claim access that was never given or was taken away since. */
async function stateOf(request: DocAccessRequest, requester: Requester): Promise<DocRequestState> {
  const [row] = await db.select({ value: cache.value }).from(cache).where(and(rowOf(request), gt(cache.expiresAt, sql`now()`)));
  if (!row || !requester) return "ended";
  if (row.value === "open") return "open";
  if (await canOpenDoc(request.docId, requester.userId)) return "allowed";
  return row.value === "declined" ? "declined" : "ended";
}

const oneLine = (text: string) => text.trim().replace(/\s+/g, " ");

export function docRequestNames(title: string, user: { name: string; email: string } | undefined): DocRequestNames {
  const email = user && !isPlaceholderEmail(user.email) ? user.email : null;
  return { title: oneLine(title), name: oneLine(user?.name ?? "") || email, email };
}

/** The request as whoever may share the Doc sees it. Null for anyone else and for a Doc that is gone. */
export async function readDocRequest(actor: DocActor, request: DocAccessRequest) {
  const read = await readDoc({ ...actor, docId: request.docId }).catch(gone);
  if (!read?.canManage) return null;
  const requester = await requesterOf(actor.organizationId, request.memberId);
  return { state: await stateOf(request, requester), ...docRequestNames(read.doc.title, requester?.user) };
}

/** Moves the row on if it is still at `from`, so the first answer wins. */
async function moveDocRequest(request: DocAccessRequest, from: DocRequestState, to: DocRequestState) {
  const moved = await db.update(cache).set({ value: to, updatedAt: sql`now()` })
    .where(and(rowOf(request), eq(cache.value, from), gt(cache.expiresAt, sql`now()`))).returning({ docId: cache.cacheKey });
  return moved.length > 0;
}

/** Adds the person to the Doc's readers. When the readers changed in between, it reads them again once. */
async function letIn(actor: DocActor, request: DocAccessRequest, userId: string, again = true): Promise<"allowed" | "live" | "owner" | "failed"> {
  const { docId, memberId } = request;
  try {
    // By now the whole team may see the Doc, or the person was added under Share. Sharing it here could only narrow that.
    if (await canOpenDoc(docId, userId)) return "allowed";
    const before = (await listDocAccessMembers(actor, docId)).map(reader => reader.memberId);
    await manageDoc(actor, docId, {
      visibility: "specific", sharedMemberIds: [...before, memberId], reviewed: { visibility: "specific", memberIds: before },
    });
    return "allowed";
  } catch (error) {
    const code = error instanceof DocError ? error.code : null;
    if (code === "version_conflict" && again) return letIn(actor, request, userId, false);
    if (code === "data_confirmation_required") return "live";
    if (code === "data_owner_required") return "owner";
    // A lost answer from the database leaves open whether the change was saved.
    return !code && await canOpenDoc(docId, userId).catch(() => false) ? "allowed" : "failed";
  }
}

type Decided = {
  state: DocRequestAnswer;
  /** Absent for a Doc that this person cannot see. */
  names?: DocRequestNames;
  /** Whether this person created the Doc. */
  created?: boolean;
  /** This answer let the requester in, and nobody told them yet. */
  tell?: true;
};

/**
 * Answers a request for whoever pressed a button. Nobody passes a refusal on to the requester, because that would confirm that
 * the Doc exists.
 */
export async function decideDocRequest(
  actor: DocActor, request: DocAccessRequest, decision: "allow" | "decline", surface: "web" | "slack" | "teams",
): Promise<Decided> {
  const { docId, memberId } = request;
  const read = await readDoc({ ...actor, docId }).catch(gone);
  if (!read) return { state: "ended" };
  const requester = await requesterOf(actor.organizationId, memberId);
  const created = read.doc.createdByUserId === actor.userId;
  const about = { names: docRequestNames(read.doc.title, requester?.user), created };
  if (!read.canManage) return { state: "forbidden", ...about };
  if (!requester) {
    await dropDocRequest(request);
    return { state: "ended", ...about };
  }
  const captured = (action: "allowed" | "declined") => captureProductEvent("waka_doc_access_request_changed",
    { userId: actor.userId, orgId: actor.organizationId, source: surface === "web" ? "web" : "agent" }, { action, surface, recipient: created ? "creator" : "admin" });
  if (decision === "decline") {
    const opens = await canOpenDoc(docId, requester.userId);
    if (await moveDocRequest(request, "open", opens ? "allowed" : "declined") && !opens) captured("declined");
    return { state: await stateOf(request, requester), ...about };
  }
  // Taken before the grant, so two people cannot give opposite answers.
  if (!await moveDocRequest(request, "open", "allowed")) return { state: await stateOf(request, requester), ...about };
  const state = await letIn(actor, request, requester.userId);
  if (state !== "allowed") {
    await moveDocRequest(request, "allowed", "open");
    return { state, ...about };
  }
  captured("allowed");
  return { state, tell: true, ...about };
}

type RequestListActor = DocActor & { role?: string };

async function isAdminActor(actor: RequestListActor): Promise<boolean> {
  if (actor.role !== undefined) return isOrgAdminRole(actor.role);
  const row = await db.query.member.findFirst({
    where: { organizationId: actor.organizationId, userId: actor.userId },
    columns: { role: true },
  });
  return isOrgAdminRole(row?.role);
}

type RawReceivedRow = {
  docId: string;
  docTitle: string;
  memberId: string;
  requesterUserId: string;
  requesterName: string | null;
  requesterEmail: string | null;
  value: string;
  at: Date;
};

/**
 * Fetches active Doc access requests scoped strictly to this team's members and to Docs this member owns
 * (or orphaned/automation Docs when the member is an admin, matching `whoDecides`).
 */
async function queryReceivedDocRequestRows(actor: RequestListActor, onlyOpen: boolean): Promise<RawReceivedRow[]> {
  const admin = await isAdminActor(actor);
  const ownerFilter = admin
    ? sql`(d."createdByUserId" = ${actor.userId} OR d."createdByUserId" IS NULL OR NOT EXISTS (
        SELECT 1 FROM member cm WHERE cm."organizationId" = d."organizationId" AND cm."userId" = d."createdByUserId"
      ))`
    : sql`d."createdByUserId" = ${actor.userId}`;
  const valueFilter = onlyOpen
    ? sql`c.value = 'open'`
    : sql`c.value IN ('open', 'allowed', 'declined')`;
  return db.execute<RawReceivedRow>(sql`
    SELECT
      d.id AS "docId",
      d.title AS "docTitle",
      m.id AS "memberId",
      m."userId" AS "requesterUserId",
      u.name AS "requesterName",
      u.email AS "requesterEmail",
      c.value AS "value",
      CASE
        WHEN c.value = 'open' AND c.expires_at IS NOT NULL THEN c.expires_at - interval '14 days'
        ELSE c.updated_at
      END AS "at"
    FROM doc d
    JOIN member m ON m."organizationId" = d."organizationId"
    JOIN "user" u ON u.id = m."userId"
    JOIN chat_state_cache c ON c.key_prefix = ${DOC_REQUEST_PREFIX} || m.id AND c.cache_key = d.id
    WHERE d."organizationId" = ${actor.organizationId}
      AND ${ownerFilter}
      AND c.expires_at > now()
      AND ${valueFilter}
    ORDER BY "at" DESC, d.id DESC
  `, "objects");
}

/** Counts open incoming Doc access requests that this member can currently decide on. */
export async function countOpenReceivedDocRequests(actor: RequestListActor): Promise<number> {
  const rows = await queryReceivedDocRequestRows(actor, true);
  if (!rows.length) return 0;
  const checked = await Promise.all(rows.map(row => canShareDoc(row.docId, actor.userId)));
  return checked.filter(Boolean).length;
}

/** Incoming Doc access requests for this member, with live permission and state checks. */
export async function listReceivedDocRequests(actor: RequestListActor): Promise<ReceivedDocRequest[]> {
  const rows = await queryReceivedDocRequestRows(actor, false);
  if (!rows.length) return [];
  const resolved = await Promise.all(rows.map(async (row): Promise<ReceivedDocRequest | null> => {
    const read = await readDoc({ organizationId: actor.organizationId, userId: actor.userId, docId: row.docId }).catch(gone);
    if (!read?.canManage) return null;
    const state: DocRequestState = row.value === "open"
      ? "open"
      : await canOpenDoc(row.docId, row.requesterUserId)
        ? "allowed"
        : row.value === "declined" ? "declined" : "ended";
    const names = docRequestNames(read.doc.title, { name: row.requesterName ?? "", email: row.requesterEmail ?? "" });
    const at = row.at instanceof Date ? row.at.toISOString() : new Date(row.at).toISOString();
    return { docId: row.docId, memberId: row.memberId, ...names, state, at };
  }));
  return resolved.filter((entry): entry is ReceivedDocRequest => entry !== null);
}

function parseSentTimestamp(value: string, fallback: Date): string {
  try {
    const parsed = JSON.parse(value) as { requestedAt?: unknown };
    if (typeof parsed?.requestedAt === "string" && !Number.isNaN(Date.parse(parsed.requestedAt))) {
      return parsed.requestedAt;
    }
  } catch {
    // Fall back to cache timestamp if malformed.
  }
  return fallback.toISOString();
}

/**
 * Outgoing Doc access requests sent by this user. Unreadable Docs always return the exact same neutral shape
 * (`state: "sent"`, `title: null`, original `requestedAt`) regardless of whether the Doc exists, belongs to
 * another team, was declined, or had access revoked.
 */
export async function listSentDocRequests(actor: DocActor): Promise<SentDocRequest[]> {
  const rows = await db
    .select({ docId: cache.cacheKey, value: cache.value, updatedAt: cache.updatedAt })
    .from(cache)
    .where(and(eq(cache.keyPrefix, DOC_REQUEST_SENT_PREFIX + actor.userId), gt(cache.expiresAt, sql`now()`)));
  if (!rows.length) return [];
  const entries = rows
    .map(row => ({ docId: row.docId, at: parseSentTimestamp(row.value, row.updatedAt) }))
    .sort((a, b) => b.at.localeCompare(a.at) || b.docId.localeCompare(a.docId));
  const resolved = await Promise.all(entries.map(async ({ docId, at }): Promise<SentDocRequest | null> => {
    const read = await readDoc({ docId, userId: actor.userId }).catch(gone);
    if (read) {
      if (read.doc.organizationId !== actor.organizationId) return null;
      return { docId, title: oneLine(read.doc.title), state: "allowed", at };
    }
    return { docId, title: null, state: "sent", at };
  }));
  return resolved.filter((entry): entry is SentDocRequest => entry !== null);
}

/** Received and sent team requests for the Activity page. */
export async function listActivityRequests(actor: RequestListActor): Promise<ActivityRequests> {
  const [received, sent] = await Promise.all([listReceivedDocRequests(actor), listSentDocRequests(actor)]);
  return { received, sent };
}
