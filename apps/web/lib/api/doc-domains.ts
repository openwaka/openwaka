import { db, DocError, tables } from "@waka/db";
import { and, eq, isNotNull, not, sql } from "drizzle-orm";
import { z } from "zod";
import { captureProductEvent } from "../analytics/product-server";
import {
  disconnect,
  expiredClaim,
  expiredSite,
  isSiteDoc,
  releaseDocDomain,
  siteDomainHosting,
  type CleanupProvider,
} from "./doc-domain-cleanup";
import { docHostname } from "./doc-hostname";
import { docDomainSecret, docDomainSettings, vercelDomains } from "./doc-vercel";
import { siteSettings } from "./site-hosting";
import type { DocDomain } from "../doc-domain";
import { docFailure, docJson } from "./docs-api";
import { requireOrgMember } from "./org-context";
import { isOrgAdminRole } from "./org-role";

const { docDomain: domains } = tables;
export type DomainProvider = ReturnType<typeof vercelDomains> & {
  onVerified?: (hostname: string) => Promise<void>;
};
const change = z.object({ action: z.enum(["add", "check", "remove"]), hostname: z.string() });

async function claim(
  hostname: string,
  organizationId: string,
  docId: string,
  provider: DomainProvider,
  isSite: boolean,
  cleanupProvider?: CleanupProvider,
) {
  // A rightful owner can reclaim an expired domain without waiting for the daily cleanup.
  await releaseDocDomain(hostname, cleanupProvider);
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
    await db.update(domains).set(isSite ? expiredSite : disconnect).where(reservation);
    throw error;
  });
}

async function resolveTargetProvider(docId: string, isSite: boolean, override?: DomainProvider): Promise<
  | { ok: true; provider: DomainProvider; cleanupProvider?: CleanupProvider }
  | { ok: false; error: "not_found" | "site_publish_required"; status: number }
> {
  if (override) return { ok: true, provider: override, cleanupProvider: override };
  if (isSite) {
    const site = await siteDomainHosting(docId);
    if (!site) return { ok: false, error: "not_found", status: 404 };
    if (!site.vercel) return { ok: false, error: "site_publish_required", status: 400 };
    const vercel = site.vercel;
    return {
      ok: true,
      provider: {
        exists: vercel.exists,
        add: vercel.add,
        remove: site.remove,
        inspect: vercel.inspect,
        onVerified: hostname => site.host.neon.addDomain(docId, "https://" + hostname),
      },
    };
  }
  const settings = docDomainSettings();
  if (!settings) return { ok: false, error: "not_found", status: 404 };
  return { ok: true, provider: vercelDomains(settings) };
}

async function listDocDomains(
  { orgId, docId, isActive, provider }: { orgId: string; docId: string; isActive: boolean; provider: DomainProvider },
): Promise<DocDomain[]> {
  const scope = and(eq(domains.organizationId, orgId), eq(domains.docId, docId));
  const rows = await db.select().from(domains).where(and(scope, not(expiredClaim))).orderBy(domains.hostname);
  return Promise.all(rows.map(async ({ hostname, verifiedAt }): Promise<DocDomain> => {
    if (!isActive) return { hostname, status: "paused", records: [] };
    // One name the provider cannot answer for must not hide the others or its own Remove button.
    const domain = await provider.inspect(hostname, orgId, false).catch(() => null);
    if (!domain) return { hostname, status: "failed", records: [] };
    // Only an explicit check can finish verification.
    return verifiedAt ? domain : { ...domain, status: "pending" };
  }));
}

async function changeDocDomain(input: {
  orgId: string;
  docId: string;
  userId: string;
  action: "add" | "check" | "remove";
  rawHostname: string;
  isSite: boolean;
  provider: DomainProvider;
  cleanupProvider?: CleanupProvider;
}): Promise<
  | { ok: true; domain?: DocDomain }
  | { ok: false; error: string; status: number }
> {
  const { orgId, docId, userId, action, rawHostname, isSite, provider, cleanupProvider } = input;
  const scope = and(eq(domains.organizationId, orgId), eq(domains.docId, docId));
  const record = (outcome: string) => captureProductEvent("waka_doc_domain_finished", { userId, orgId }, { action, outcome });
  function reject(error: string, status = 409) {
    record("rejected");
    return { ok: false as const, error, status };
  }
  const hostname = docHostname(rawHostname);
  if (!hostname) return reject("invalid_hostname", 400);
  const matches = and(scope, eq(domains.hostname, hostname));
  if (action === "remove") {
    const [row] = await db.update(domains).set(isSite ? expiredSite : disconnect)
      .where(isSite ? and(matches, not(expiredClaim)) : matches).returning();
    if (!row) return reject("not_found", 404);
    record("disconnected");
    await releaseDocDomain(hostname, cleanupProvider ?? provider);
    return { ok: true };
  }

  const row = action === "add" ? await claim(hostname, orgId, docId, provider, isSite, cleanupProvider)
    : (await db.select().from(domains).where(and(matches, not(expiredClaim))))[0];
  if (typeof row === "string") return reject(row);
  if (!row) return reject("expired");
  const domain = await provider.inspect(hostname, orgId, true);
  if (domain.status !== "pending") {
    if (provider.onVerified) await provider.onVerified(hostname);
    if (!row.verifiedAt) {
      // Never apply a delayed verification to a replacement claim.
      const [verified] = await db.update(domains).set({ verifiedAt: new Date() })
        .where(and(matches, eq(domains.createdAt, row.createdAt), not(expiredClaim))).returning();
      if (!verified) return reject("expired");
    }
  }
  record(domain.status);
  return { ok: true, domain };
}

export async function listSiteDomains(orgId: string, docId: string, provider?: DomainProvider) {
  const resolved = await resolveTargetProvider(docId, true, provider);
  if (!resolved.ok) throw new DocError(resolved.error);
  return listDocDomains({ orgId, docId, isActive: true, provider: resolved.provider });
}

export async function manageSiteDomain(input: {
  orgId: string;
  docId: string;
  userId: string;
  action: "add" | "check" | "remove";
  hostname: string;
  provider?: DomainProvider;
}) {
  const resolved = await resolveTargetProvider(input.docId, true, input.provider);
  if (!resolved.ok) throw new DocError(resolved.error);
  return changeDocDomain({
    orgId: input.orgId,
    docId: input.docId,
    userId: input.userId,
    action: input.action,
    rawHostname: input.hostname,
    isSite: true,
    provider: resolved.provider,
    cleanupProvider: resolved.cleanupProvider,
  });
}

export async function docDomainsResponse(request: Request, { orgId, docId }: { orgId: string; docId: string }, provider?: DomainProvider) {
  if (!provider && !docDomainSettings() && !siteDomainConfigured()) return docJson({ error: "not_found" }, 404);
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return docJson({ error: ctx.error }, ctx.status);
  const { userId, role } = ctx.actor;
  const doc = await db.query.doc.findFirst({
    where: { id: docId, organizationId: orgId }, columns: { createdByUserId: true, visibility: true },
  });
  if (!doc) return docJson({ error: "not_found" }, 404);
  if (doc.createdByUserId !== userId && !isOrgAdminRole(role)) return docJson({ error: "forbidden" }, 403);
  const isSite = await isSiteDoc(docId);
  const resolved = await resolveTargetProvider(docId, isSite, provider);
  if (!resolved.ok) return docJson({ error: resolved.error }, resolved.status);

  const isActive = isSite || doc.visibility === "public";
  if (request.method === "GET") {
    const items = await listDocDomains({ orgId, docId, isActive, provider: resolved.provider });
    return docJson({ items });
  }

  const input = change.safeParse(await request.json().catch(() => null));
  if (!input.success) return docJson({ error: "invalid_request" }, 400);
  const { action } = input.data;
  if (!isActive && action !== "remove") return docJson({ error: "not_found" }, 404);
  try {
    const result = await changeDocDomain({
      orgId,
      docId,
      userId,
      action,
      rawHostname: input.data.hostname,
      isSite,
      provider: resolved.provider,
      cleanupProvider: resolved.cleanupProvider,
    });
    if (!result.ok) return docJson({ error: result.error }, result.status);
    return docJson(result.domain ? { domain: result.domain } : {});
  } catch (error) {
    captureProductEvent("waka_doc_domain_finished", { userId, orgId }, { action, outcome: "failed" });
    return docFailure(error);
  }
}

export function siteDomainConfigured(env = process.env) {
  return !!siteSettings(env) && !!docDomainSecret(env);
}
