import { db, tables } from "@waka/db";
import { and, eq, isNotNull, not } from "drizzle-orm";
import { z } from "zod";
import { captureProductEvent } from "../analytics/product-server";
import { disconnect, expiredClaim, releaseDocDomain } from "./doc-domain-cleanup";
import { docHostname } from "./doc-hostname";
import { docDomainSettings, vercelDomains } from "./doc-vercel";
import { docFailure, docJson } from "./docs-api";
import { requireOrgMember } from "./org-context";
import { isOrgAdminRole } from "./org-role";

const { docDomain: domains, organization } = tables;
type Provider = ReturnType<typeof vercelDomains>;
const change = z.object({ action: z.enum(["add", "check", "remove"]), hostname: z.string() });

async function claim(hostname: string, organizationId: string, docId: string, provider: Provider) {
  // A rightful owner can reclaim an expired domain without waiting for the daily cleanup.
  await releaseDocDomain(hostname, provider);
  return db.transaction(async tx => {
    // Serialize the quota check only within this team. The primary key arbitrates across teams.
    await tx.select({ id: organization.id }).from(organization).where(eq(organization.id, organizationId)).for("no key update");
    const active = and(eq(domains.organizationId, organizationId), isNotNull(domains.docId), not(expiredClaim));
    if (await tx.$count(domains, active) >= 20) return "domain_limit";
    const [row] = await tx.insert(domains).values({ hostname, organizationId, docId }).onConflictDoNothing().returning();
    if (!row) return "domain_conflict";
    if (!await provider.add(hostname)) {
      // Already registered outside this feature. Never queue that alias for remote deletion.
      await tx.delete(domains).where(eq(domains.hostname, hostname));
      return "domain_conflict";
    }
    return row;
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
    where: { id: docId, organizationId: orgId, visibility: "public" }, columns: { createdByUserId: true },
  });
  if (!doc) return docJson({ error: "not_found" }, 404);
  if (doc.createdByUserId !== userId && !isOrgAdminRole(role)) return docJson({ error: "forbidden" }, 403);
  const scope = and(eq(domains.organizationId, orgId), eq(domains.docId, docId));
  if (request.method === "GET") {
    const rows = await db.select().from(domains).where(and(scope, not(expiredClaim))).orderBy(domains.hostname);
    const items = await Promise.all(rows.map(async row => {
      const domain = await provider.inspect(row.hostname, orgId, false);
      // Only an explicit check can finish verification.
      if (!row.verifiedAt) domain.status = "pending";
      return domain;
    }));
    return docJson({ items });
  }

  const input = change.safeParse(await request.json().catch(() => null));
  if (!input.success) return docJson({ error: "invalid_request" }, 400);
  const { action } = input.data;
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
