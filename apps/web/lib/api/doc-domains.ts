import { db, tables } from "@waka/db";
import { and, eq, isNotNull, not, sql } from "drizzle-orm";
import { z } from "zod";
import { captureProductEvent } from "../analytics/product-server";
import { disconnect, expiredClaim, releaseDocDomain } from "./doc-domain-cleanup";
import { docHostname } from "./doc-hostname";
import { docDomainSettings, vercelDomains } from "./doc-vercel";
import type { DocDomain } from "../doc-domain";
import { docFailure, docJson } from "./docs-api";
import { requireOrgMember } from "./org-context";
import { isOrgAdminRole } from "./org-role";

const { docDomain: domains } = tables;
type Provider = ReturnType<typeof vercelDomains>;
const change = z.object({ action: z.enum(["add", "check", "remove"]), hostname: z.string() });

async function claim(hostname: string, organizationId: string, docId: string, provider: Provider) {
  // A rightful owner can reclaim an expired domain without waiting for the daily cleanup.
  await releaseDocDomain(hostname, provider);
  if (await provider.exists(hostname)) return "domain_conflict";
  const reserved = await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"waka:doc-domains:" + organizationId}, 0))`);
    const active = and(eq(domains.organizationId, organizationId), isNotNull(domains.docId), not(expiredClaim));
    if (await tx.$count(domains, active) >= 20) return "domain_limit";
    const [row] = await tx.insert(domains).values({ hostname, organizationId, docId }).onConflictDoNothing().returning();
    return row ?? "domain_conflict";
  });
  if (typeof reserved === "string") return reserved;

  // The reservation is durable before POST. Serialize only this hostname with concurrent removal.
  const reservation = and(eq(domains.hostname, hostname), eq(domains.createdAt, reserved.createdAt),
    eq(domains.organizationId, organizationId), eq(domains.docId, docId));
  return db.transaction(async tx => {
    const [row] = await tx.select().from(domains).where(reservation).for("update");
    if (!row) return "domain_conflict";
    if (await provider.add(hostname)) return row;
    // A deployment alias raced the preflight. Never enqueue it for remote deletion.
    await tx.delete(domains).where(reservation);
    return "domain_conflict";
  }).catch(async error => {
    // A lost response may have followed a successful POST. Cleanup can safely retry DELETE.
    await db.update(domains).set(disconnect).where(reservation);
    throw error;
  });
}

export async function docDomainsResponse(request: Request, { orgId, docId }: { orgId: string; docId: string }, provider?: Provider) {
  if (!provider) {
    const settings = docDomainSettings();
    if (!settings) return docJson({ error: "not_found" }, 404);
    provider = vercelDomains(settings);
  }
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return docJson({ error: ctx.error }, ctx.status);
  const { userId, role } = ctx.actor;
  const doc = await db.query.doc.findFirst({
    where: { id: docId, organizationId: orgId }, columns: { createdByUserId: true, visibility: true },
  });
  if (!doc) return docJson({ error: "not_found" }, 404);
  if (doc.createdByUserId !== userId && !isOrgAdminRole(role)) return docJson({ error: "forbidden" }, 403);
  const isPublic = doc.visibility === "public";
  const scope = and(eq(domains.organizationId, orgId), eq(domains.docId, docId));
  if (request.method === "GET") {
    const rows = await db.select().from(domains).where(and(scope, not(expiredClaim))).orderBy(domains.hostname);
    const items = await Promise.all(rows.map(async ({ hostname, verifiedAt }): Promise<DocDomain> => {
      if (!isPublic) return { hostname, status: "paused", records: [] };
      // One name the provider cannot answer for must not hide the others or its own Remove button.
      const domain = await provider.inspect(hostname, orgId, false).catch(() => null);
      if (!domain) return { hostname, status: "failed", records: [] };
      // Only an explicit check can finish verification.
      return verifiedAt ? domain : { ...domain, status: "pending" };
    }));
    return docJson({ items });
  }

  const input = change.safeParse(await request.json().catch(() => null));
  if (!input.success) return docJson({ error: "invalid_request" }, 400);
  const { action } = input.data;
  if (!isPublic && action !== "remove") return docJson({ error: "not_found" }, 404);
  const record = (outcome: string) => captureProductEvent("waka_doc_domain_finished", { userId, orgId }, { action, outcome });
  function reject(error: string, status = 409) {
    record("rejected");
    return docJson({ error }, status);
  }
  try {
    const hostname = docHostname(input.data.hostname);
    if (!hostname) return reject("invalid_hostname", 400);
    const matches = and(scope, eq(domains.hostname, hostname));
    if (action === "remove") {
      const [row] = await db.update(domains).set(disconnect).where(matches).returning();
      if (!row) return reject("not_found", 404);
      record("disconnected");
      await releaseDocDomain(hostname, provider);
      return docJson({});
    }

    const row = action === "add" ? await claim(hostname, orgId, docId, provider)
      : (await db.select().from(domains).where(and(matches, not(expiredClaim))))[0];
    if (typeof row === "string") return reject(row);
    if (!row) return reject("expired");
    const domain = await provider.inspect(hostname, orgId, true);
    if (domain.status !== "pending" && !row.verifiedAt) {
      // Never apply a delayed verification to a replacement claim.
      const [verified] = await db.update(domains).set({ verifiedAt: new Date() })
        .where(and(matches, eq(domains.createdAt, row.createdAt), not(expiredClaim))).returning();
      if (!verified) return reject("expired");
    }
    record(domain.status);
    return docJson({ domain });
  } catch (error) {
    record("failed");
    return docFailure(error);
  }
}
