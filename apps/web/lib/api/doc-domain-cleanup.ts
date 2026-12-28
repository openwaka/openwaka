import { db, tables } from "@waka/db";
import { and, eq, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { docDomainSettings, vercelDomains } from "./doc-vercel";

const { docDomain: domains } = tables;
export const expiredClaim = and(isNull(domains.verifiedAt), lte(domains.createdAt, sql`now() - interval '2 hours'`))!;
const detached = or(isNull(domains.docId), isNull(domains.organizationId));
export const disconnect = { docId: null, organizationId: null, verifiedAt: null };

type Provider = Pick<ReturnType<typeof vercelDomains>, "remove">;

/** Commit revocation before contacting the provider. Lock the detached row through DELETE so
 * a concurrent retry cannot remove the next owner's newly registered project domain. */
export async function releaseDocDomain(hostname: string, provider: Provider) {
  const matches = eq(domains.hostname, hostname);
  await db.update(domains).set(disconnect).where(and(matches, expiredClaim, isNotNull(domains.docId)));
  return db.transaction(async tx => {
    const [row] = await tx.select({ hostname: domains.hostname }).from(domains)
      .where(and(matches, detached)).for("update");
    if (!row) return false;
    await provider.remove(hostname);
    await tx.delete(domains).where(matches);
    return true;
  }).catch(() => false); // A failed removal stays reserved for the next sweep.
}

export async function pruneDocDomains(provider?: Provider) {
  if (!provider) {
    const settings = docDomainSettings();
    if (!settings) return 0;
    provider = vercelDomains(settings);
  }
  const rows = await db.select({ hostname: domains.hostname }).from(domains).where(or(detached, expiredClaim));
  let removed = 0;
  for (const row of rows) if (await releaseDocDomain(row.hostname, provider)) removed++;
  return removed;
}
