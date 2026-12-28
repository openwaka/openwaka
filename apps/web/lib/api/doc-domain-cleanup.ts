import { db, tables } from "@waka/db";
import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import { docDomainSecret, docDomainSettings, vercelDomains } from "./doc-vercel";
import { siteHosting, siteSettings } from "./site-hosting";

const { docDomain: domains } = tables;
const CLAIM_TTL_MS = 2 * 60 * 60 * 1000;
export const expiredClaim = and(isNull(domains.verifiedAt), lte(domains.createdAt, sql`now() - interval '2 hours'`))!;
const detached = or(isNull(domains.docId), isNull(domains.organizationId));
export const disconnect = { docId: null, organizationId: null, verifiedAt: null };
/** Keeps docId so retries still know which Site Vercel/Neon project holds the domain. */
export const expiredSite = { verifiedAt: null, createdAt: new Date(0) };

export type RemoveProvider = Pick<ReturnType<typeof vercelDomains>, "remove">;
export type CleanupProvider = RemoveProvider | ((docId: string | null) => Promise<RemoveProvider | null>);

export async function isSiteDoc(docId: string) {
  const version = await db.query.docVersion.findFirst({
    where: { docId },
    orderBy: { number: "desc" },
    columns: { sourceFormat: true },
  });
  return version?.sourceFormat === "app";
}

export async function siteDomainHosting(docId: string) {
  const settings = siteSettings();
  const secret = docDomainSecret();
  if (!settings || !secret) return null;
  const host = siteHosting(settings);
  const projectId = await host.projectId(docId);
  const vercel = projectId
    ? vercelDomains({ token: settings.token, projectId, teamId: settings.team, secret }, fetch, undefined, "/sign-in")
    : null;
  return {
    projectId,
    host,
    vercel,
    async remove(hostname: string) {
      if (vercel) await vercel.remove(hostname);
      await host.neon.removeDomain(docId, "https://" + hostname);
    },
  };
}

async function resolveCleanupProvider(docId: string | null, override?: CleanupProvider): Promise<RemoveProvider | null> {
  if (typeof override === "function") return override(docId);
  if (override) return override;
  if (docId && await isSiteDoc(docId)) {
    const site = await siteDomainHosting(docId);
    return site ? { remove: site.remove } : null;
  }
  const settings = docDomainSettings();
  return settings ? vercelDomains(settings) : null;
}

/** Commit revocation before contacting the provider. Lock the revoked row through DELETE so
 * a concurrent retry cannot remove the next owner's newly registered project domain. */
export async function releaseDocDomain(hostname: string, provider?: CleanupProvider) {
  const matches = eq(domains.hostname, hostname);
  const [existing] = await db.select({ docId: domains.docId }).from(domains).where(matches);
  if (!existing) return false;
  const site = existing.docId ? await isSiteDoc(existing.docId) : false;
  if (!site && existing.docId) {
    await db.update(domains).set(disconnect).where(and(matches, eq(domains.docId, existing.docId), expiredClaim));
  }
  return db.transaction(async tx => {
    const [row] = await tx.select({
      hostname: domains.hostname,
      docId: domains.docId,
      organizationId: domains.organizationId,
      verifiedAt: domains.verifiedAt,
      createdAt: domains.createdAt,
    }).from(domains).where(matches).for("update");
    if (!row) return false;
    const isDetached = !row.docId || !row.organizationId;
    const isExpired = !row.verifiedAt && row.createdAt.getTime() <= Date.now() - CLAIM_TTL_MS;
    if (!isDetached && !isExpired) return false;
    const target = await resolveCleanupProvider(row.docId, provider);
    if (!target) return false;
    await target.remove(hostname);
    await tx.delete(domains).where(matches);
    return true;
  }).catch(() => false); // A failed removal stays reserved for the next sweep.
}

export async function pruneDocDomains(provider?: CleanupProvider) {
  if (!provider && !docDomainSettings() && !siteSettings()) return 0;
  const rows = await db.select({ hostname: domains.hostname }).from(domains).where(or(detached, expiredClaim));
  let removed = 0;
  for (const row of rows) if (await releaseDocDomain(row.hostname, provider)) removed++;
  return removed;
}
