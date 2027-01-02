import { createHash, randomBytes } from "node:crypto";
import { db, starterClaimHashes, tables, withAdvisoryLocks } from "@waka/db";
import { and, asc, desc, eq, getTableColumns, gt, ilike, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { earlyAccessSince } from "../early-access-config";
import { EARLY_ACCESS_UNUSED_RETENTION_DAYS, earlyAccessDeletesAt, earlyAccessExpiresAt } from "../auth/early-access";
import { sendEarlyAccessEmail } from "../early-access-email";
import { captureAggregateEvent } from "../analytics/product-server";
import { parseStrictJsonBody, parseStrictQuery } from "../contracts/http";
import {
  ListPlatformEarlyAccessQuerySchema, ReviewPlatformEarlyAccessBodySchema,
  type ListPlatformEarlyAccessResponse, type PlatformEarlyAccessApplication,
  type GetPlatformEarlyAccessResponse, type PlatformEarlyAccessConflict, type ReviewPlatformEarlyAccessResponse,
} from "../contracts/platform";
import { platformJson, platformRequest } from "./platform-auth";

type Application = typeof tables.earlyAccessApplication.$inferSelect & { deletesAt: Date | null };
const table = tables.earlyAccessApplication;
const columns = { ...getTableColumns(table), deletesAt: earlyAccessDeletesAt().mapWith(table.createdAt) };

/** `ann+waka@example.com` is `ann@example.com`. Only the hints for reviewers use this: a tag never changes who gets credits. */
const withoutTag = (email: string) => email.replace(/^([^@+]+)\+[^@]*@/, "$1@");
const untaggedEmail = sql<string>`regexp_replace(${table.email}, '^([^@+]+)[+][^@]*@', '\\1@')`;

async function serializeApplications(rows: Application[]): Promise<PlatformEarlyAccessApplication[]> {
  if (!rows.length) return [];
  const hashes = new Map(rows.map(row => [row.id, [row.email, withoutTag(row.email)]
    .flatMap(email => starterClaimHashes({ email, emailVerified: true, accounts: [] }).lookupHashes)]));
  const allHashes = [...hashes.values()].flat();
  const organizationIds = rows.flatMap(row => row.organizationId ? [row.organizationId] : []);
  const [prior, claims, related, organizations] = await Promise.all([
    db.select({ email: sql<string>`lower(${tables.user.email})` }).from(tables.user).where(and(
      inArray(sql`lower(${tables.user.email})`, rows.map(row => row.email)), sql`${tables.user.createdAt} < ${earlyAccessSince()}`,
    )),
    allHashes.length ? db.select({ hash: tables.starterCreditClaim.identityHash }).from(tables.starterCreditClaim)
      .where(inArray(tables.starterCreditClaim.identityHash, allHashes)) : [],
    // Claims store the exact address, so one tag cannot be found from another. Applications still have theirs.
    db.select({ id: table.id, email: untaggedEmail, claimedAt: table.claimedAt }).from(table)
      .where(inArray(untaggedEmail, rows.map(row => withoutTag(row.email)))),
    organizationIds.length ? db.select({ id: tables.organization.id, name: tables.organization.name }).from(tables.organization)
      .where(inArray(tables.organization.id, organizationIds)) : [],
  ]);
  const oldEmails = new Set(prior.map(row => row.email));
  const sameAddress = (row: Application) => related.filter(other => other.id !== row.id && other.email === withoutTag(row.email));
  const claimedHashes = new Set(claims.map(row => row.hash));
  const teams = new Map(organizations.map(row => [row.id, row]));
  return rows.map(row => ({
    id: row.id, email: row.email, company: row.company, role: row.role, companySize: row.companySize, companyKind: row.companyKind,
    chatApps: row.chatApps, tools: row.tools, firstTask: row.firstTask, locale: row.locale, sourcePage: row.sourcePage,
    contactApp: row.contactApp, contactHandle: row.contactHandle, website: row.website,
    region: row.region, targetMarkets: row.targetMarkets,
    status: row.status, createdAt: row.createdAt.toISOString(), reviewedAt: row.reviewedAt?.toISOString() ?? null,
    approvalEmailSentAt: row.approvalEmailSentAt?.toISOString() ?? null, claimedAt: row.claimedAt?.toISOString() ?? null,
    expiresAt: row.status === "approved" && !row.claimedAt ? earlyAccessExpiresAt(row)?.toISOString() ?? null : null,
    deletesAt: row.deletesAt?.toISOString() ?? null,
    organization: row.organizationId ? teams.get(row.organizationId) ?? null : null,
    existingAccount: oldEmails.has(row.email),
    hadCredits: sameAddress(row).some(other => other.claimedAt) || hashes.get(row.id)!.some(hash => claimedHashes.has(hash)),
    sameAddressApplied: sameAddress(row).length > 0,
  }));
}

export async function listPlatformEarlyAccess(request: Request): Promise<Response> {
  return platformRequest(request, async () => {
    const parsed = parseStrictQuery(request, ListPlatformEarlyAccessQuerySchema);
    if (!parsed.success) return platformJson({ error: "invalid_request" }, 400);
    const { q, status, cursor } = parsed.data;
    const order = status === "pending" ? asc : desc;
    const compare = status === "pending" ? gt : lt;
    const search = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    const rows = await db.select(columns).from(table).where(and(
      eq(table.status, status), q ? or(ilike(table.email, search), ilike(table.company, search)) : undefined,
      cursor ? or(compare(table.createdAt, cursor.createdAt), and(eq(table.createdAt, cursor.createdAt), compare(table.id, cursor.id))) : undefined,
    )).orderBy(order(table.createdAt), order(table.id)).limit(26);
    const page = rows.slice(0, 25);
    const last = page.at(-1);
    return platformJson<ListPlatformEarlyAccessResponse>({
      applications: await serializeApplications(page),
      pendingCount: await db.$count(table, eq(table.status, "pending")),
      nextCursor: rows.length > 25 && last ? Buffer.from(last.createdAt.toISOString() + "\n" + last.id).toString("base64url") : null,
    });
  }, earlyAccessSince() !== null);
}

export async function getPlatformEarlyAccess(request: Request, id: string): Promise<Response> {
  return platformRequest(request, async () => {
    const rows = await db.select(columns).from(table).where(eq(table.id, id));
    const [application] = await serializeApplications(rows);
    return application ? platformJson<GetPlatformEarlyAccessResponse>({ application }) : platformJson({ error: "not_found" }, 404);
  }, earlyAccessSince() !== null);
}

async function unchanged(id: string, decision: string, expectedCreatedAt?: number): Promise<Response> {
  const rows = await db.select(columns).from(table).where(eq(table.id, id));
  const [application] = await serializeApplications(rows);
  if (!application) return platformJson({ error: "not_found" }, 404);
  // A repeated decision is a replay only for the answers it was made on.
  const sameAnswers = expectedCreatedAt === undefined || Date.parse(application.createdAt) === expectedCreatedAt;
  if (sameAnswers && !application.claimedAt && (decision === "approve" && application.status === "approved" || decision === "decline" && application.status === "declined")) {
    return platformJson<ReviewPlatformEarlyAccessResponse>({ application, emailSent: false });
  }
  return platformJson<PlatformEarlyAccessConflict>({ error: "conflict", application }, 409);
}

export async function reviewPlatformEarlyAccess(request: Request, id: string): Promise<Response> {
  let action: string | undefined;
  const response = await platformRequest(request, async () => {
    const parsed = await parseStrictJsonBody(request, ReviewPlatformEarlyAccessBodySchema);
    if (!parsed.success) return platformJson({ error: "invalid_request" }, 400);
    const { action: decision, expectedStatus, expectedCreatedAt } = parsed.data;
    action = decision;
    // The conditional update decides once. The lock only prevents simultaneous explicit resends.
    // An interrupted send is never retried automatically; repeating a decision returns the stored result.
    const locked = await withAdvisoryLocks([`waka:early-access-review:${id}`], async () => {
      const token = randomBytes(32).toString("base64url");
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const allowed = decision === "approve" ? ["pending", "declined"] as const : decision === "decline" ? ["pending"] as const : ["approved"] as const;
      const [row] = await db.update(table).set({
        ...(decision !== "resend" ? { status: decision === "approve" ? "approved" as const : "declined" as const, reviewedAt: new Date() } : {}),
        ...(decision !== "decline" ? { tokenHash, approvalEmailSentAt: null } : {}),
      }).where(and(
        eq(table.id, id), eq(table.status, expectedStatus), inArray(table.status, allowed), isNull(table.claimedAt),
        // Reviewers read milliseconds, and the column can hold microseconds.
        expectedCreatedAt === undefined ? undefined : sql`floor(extract(epoch FROM ${table.createdAt}) * 1000) = ${expectedCreatedAt}`,
        // A row whose time is up counts as gone, also before the daily cleanup has deleted it.
        decision === "resend" ? gt(table.reviewedAt, new Date(Date.now() - EARLY_ACCESS_UNUSED_RETENTION_DAYS * 86_400_000))
          : sql`${earlyAccessDeletesAt()} > now()`,
      )).returning(columns);
      if (!row) return unchanged(id, decision, expectedCreatedAt);
      if (decision !== "resend") captureAggregateEvent("waka_early_access_reviewed", { action: decision });
      let emailSent = false;
      if (decision === "approve" || decision === "resend") {
        try {
          await sendEarlyAccessEmail(row, token);
          row.approvalEmailSentAt = new Date();
          await db.update(table).set({ approvalEmailSentAt: row.approvalEmailSentAt }).where(and(eq(table.id, id), eq(table.tokenHash, tokenHash)));
          emailSent = true;
        } catch { /* The stored decision survives a failed or unknown send. */ }
        captureAggregateEvent("waka_early_access_email", { outcome: emailSent ? "sent" : "failed" });
      }
      return platformJson<ReviewPlatformEarlyAccessResponse>({ application: (await serializeApplications([row]))[0], emailSent });
    }, { timeout: 30_000 });
    return locked.acquired ? locked.value : unchanged(id, decision, expectedCreatedAt);
  }, earlyAccessSince() !== null);
  console.info(JSON.stringify({ event: "platform.early_access.review", applicationId: id, action, status: response.status, actor: request.headers.get("x-waka-admin-actor") }));
  return response;
}
