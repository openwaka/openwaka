import { db, withSiteLock } from "@waka/db";
import { SiteError, siteHosting, siteSettings } from "../lib/api/site-hosting";
import { sitesForMaintenance } from "../lib/api/sites";

// Run separately from access sync so an operator can verify every origin before changing returned URLs.
async function main() {
  const mode = process.argv[2];
  const settings = siteSettings();
  if (!settings || !["backfill", "disable-mail"].includes(mode) ||
      (mode === "backfill" && !process.env.WAKA_SITES_DOMAIN?.trim())) {
    throw new SiteError("Use backfill with WAKA_SITES_DOMAIN or disable-mail. Both require Site hosting settings.");
  }
  const host = siteHosting(settings);
  for (const { id, organizationId, versions } of await sitesForMaintenance(db)) {
    try {
      const result = await withSiteLock(organizationId, id, async () => {
        if (!versions.length && !await host.neon.find(id)) return;
        if (mode === "disable-mail") await host.mail(id, false);
        else await host.backfill(id);
        console.info("Site verified", id);
      });
      if (!result.acquired) throw new SiteError("Site busy. Retry.");
    } catch (error) {
      console.error("Site maintenance failed", id, error instanceof SiteError ? error.message : "Check provider access and retry.");
      process.exitCode = 1;
    }
  }
}

main().catch(error => {
  console.error(error instanceof SiteError ? error.message : "Site maintenance unavailable.");
  process.exitCode = 1;
}).finally(() => db.$client.end());
