import { createHmac } from "node:crypto";
import { createEventTrigger, openChannelSecret, type EventDelivery, db, DocError, SiteSqlError, publishDoc, readDoc, reserveSiteDoc, siteDatabase, siteUrl, tables, transaction, withDeletionLock,
  type BlobStore, type Database, type DocActor, type DocAsset, type DocDataSource, type SitePerson } from "@waka/db";
import { isPlaceholderEmail } from "@waka/db/placeholder-email";
import { and, eq } from "drizzle-orm";
import { appBaseURL } from "../auth/origin";
import { inboundUrl } from "../event-links";
import { captureProductEvent } from "../analytics/product-server";
import { workspaceBlobStore } from "./blob-runtime";
import { siteDataSecret } from "./site-data-api";
import { SiteError, siteHosting, siteSettings, sitesEnabled } from "./site-hosting";
import { packSite, siteFiles } from "./site-source";

type Doc = typeof tables.doc.$inferSelect;

function hosting() {
  const settings = siteSettings();
  if (!settings) throw new SiteError("Site hosting is unavailable.");
  return siteHosting(settings);
}

async function teamReaders(doc: Doc, tx: Database, excludeUser?: string) {
  const { organizationId, id: docId } = doc;
  const grants = doc.visibility === "specific"
    ? new Set((await tx.query.docMemberAccess.findMany({ where: { organizationId, docId } })).map(row => row.memberId)) : null;
  const members = await tx.query.member.findMany({ where: { organizationId }, with: { user: {
    columns: { name: true, email: true, emailVerified: true },
  } } });
  return members.filter(m => m.userId !== excludeUser && m.user.emailVerified && !isPlaceholderEmail(m.user.email)
    && (!grants || grants.has(m.id) || m.role === "admin" || m.userId === doc.createdByUserId))
    .map(m => ({ email: m.user.email.toLowerCase(), name: m.user.name }));
}

export async function syncSite(doc: Doc, tx: Database, excludeUser?: string) {
  const uri = await hosting().neon.connection(doc.id);
  await siteDatabase(uri).sync(await teamReaders(doc, tx, excludeUser));
}

async function sites(tx: Database, organizationId?: string) {
  // A first publication can go live and then fail to save its version. Its Doc has none, but people may already sign in.
  return tx.query.doc.findMany({ where: { ...(organizationId && { organizationId }), OR: [{ versions: { sourceFormat: "app" } }, { NOT: { versions: true } }] },
    with: { versions: { limit: 1, columns: { id: true } } }, orderBy: { id: "asc" } });
}

export async function syncTeamSites(organizationId: string, tx: Database, excludeUser?: string) {
  for (const { id, versions } of await sites(tx, organizationId)) {
    if (!versions.length && !await hosting().neon.find(id)) continue;
    const [doc] = await tx.select().from(tables.doc).where(and(eq(tables.doc.id, id), eq(tables.doc.organizationId, organizationId))).for("update");
    if (doc) await syncSite(doc, tx, excludeUser);
  }
}

/** Bring the sign-in lists of a team's Sites up to date after a change that must not wait for hosting. */
export async function refreshTeamSites(organizationId: string) {
  await transaction(tx => syncTeamSites(organizationId, tx), { timeout: 240_000 })
    .catch(() => console.warn("Site access sync failed. Retry team maintenance.", { organizationId }));
}

export async function syncAllSites() {
  for (const org of new Set((await sites(db)).map(doc => doc.organizationId))) {
    await refreshTeamSites(org);
  }
}

export async function removeSite(doc: Doc) {
  try { await hosting().remove(doc.id); }
  catch { throw new DocError("site_removal_failed_retry"); }
}

export async function removeTeamSites(organizationId: string) {
  // A failed first deployment has a durable Doc identity but no published version yet.
  const docs = await db.query.doc.findMany({ where: { organizationId }, with: { versions: { limit: 1, columns: { sourceFormat: true } } } });
  for (const doc of docs) if (!doc.versions.length || doc.versions[0]?.sourceFormat === "app") await removeSite(doc);
}

export async function managedSite(actor: DocActor, docId: string) {
  const found = await readDoc({ ...actor, docId });
  if (!found.canManage) throw new DocError("forbidden");
  if (found.sourceFormat !== "app") throw new SiteError("Choose a Site with sign-in.");
  return found;
}

export async function siteData(actor: DocActor, docId: string) {
  const { doc, currentVersion } = await managedSite(actor, docId);
  const database = siteDatabase(await hosting().neon.connection(doc.id));
  return { doc, currentVersion, database };
}

const notify = `import json, sys
event = json.load(sys.stdin)
print(event["summary"])
if event.get("link"):
    print(event["link"])`;

async function siteWebhook(tx: Database, doc: Doc, actor: DocActor, delivery: EventDelivery, first: boolean) {
  const id = "site_" + doc.id;
  if (first) await createEventTrigger(actor, { id, kind: "webhook", name: doc.title, authMode: "hmac_sha256" },
    { ...delivery, title: doc.title, handlerType: "script", scriptSource: notify, instruction: "Share Site updates in chat." }, undefined, tx);
  const source = await tx.query.eventSource.findFirst({ where: { organizationId: doc.organizationId, id, kind: "webhook" },
    columns: { webhookSecretSealed: true } });
  if (!source?.webhookSecretSealed) throw new SiteError("Site message source unavailable.");
  return { WAKA_EVENT_URL: inboundUrl(id), WAKA_EVENT_SECRET: openChannelSecret(source.webhookSecretSealed) };
}

export async function publishSite(input: {
  actor: DocActor; docId?: string; expectedVersion?: number; title?: string;
  files: DocAsset[]; people?: SitePerson[]; blobs?: BlobStore; restore?: boolean; delivery?: EventDelivery;
  data?: DocDataSource[]; confirmData?: string; restoredVersionId?: string;
}) {
  const { actor, expectedVersion, people = [] } = input;
  if (!sitesEnabled(actor.organizationId)) throw new SiteError("Sites with sign-in are not enabled for this team.");
  const host = hosting();
  const files = siteFiles(input.files);
  const source = await packSite(files);
  const result = await withDeletionLock(`waka:delete-org:${actor.organizationId}`, async () => {
    let doc: Doc;
    if (input.docId) {
      if (input.title !== undefined || expectedVersion === undefined) throw new DocError("invalid_doc");
      if (expectedVersion === 0) {
        const pending = await db.query.doc.findFirst({ where: { id: input.docId, organizationId: actor.organizationId, createdByUserId: actor.userId } });
        if (!pending) throw new DocError("not_found");
        doc = pending;
      } else {
        const found = await managedSite(actor, input.docId);
        if (found.currentVersion !== expectedVersion) throw new DocError("version_conflict");
        doc = found.doc;
      }
    } else {
      if (!input.title || expectedVersion !== undefined) throw new DocError("invalid_doc");
      doc = await reserveSiteDoc(actor, input.title);
    }
    const url = siteUrl(doc.id);
    const title = doc.title.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    const bytes = Buffer.from(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><a href="${url}">${title}</a></body></html>`);
    try {
      const published = await publishDoc({
        actor, blobs: input.blobs ?? workspaceBlobStore(), docId: doc.id, expectedVersion: expectedVersion ?? 0,
        source, sourceFormat: "app", bytes, assets: [], forceVersion: true,
        data: input.data, confirmData: input.confirmData, restoredVersionId: input.restoredVersionId,
        async deploySite(locked, tx) {
          if (locked.title !== doc.title) throw new DocError("version_conflict");
          const auth = await host.neon.create(locked.id);
          const uri = await host.neon.connection(locked.id);
          const database = siteDatabase(uri);
          if (!input.restore) await database.migrate(files);
          const webhook = await siteWebhook(tx, locked, actor, input.delivery ?? { deliveryChannel: "web" }, !expectedVersion);
          const dataSecret = siteDataSecret(locked.id);
          await database.sync(await teamReaders(locked, tx), people, [], () => host.deploy(locked.id, files, {
            ...webhook, WAKA_SITE_TITLE: locked.title,
            DATABASE_URL: database.connection, NEON_AUTH_BASE_URL: auth,
            NEON_AUTH_COOKIE_SECRET: createHmac("sha256", uri).update("cookie:" + doc.id).digest("hex"),
            ...(dataSecret && {
              WAKA_DATA_URL: `${appBaseURL()}/api/sites/${locked.id}/data`,
              WAKA_DATA_SECRET: dataSecret,
            }),
          }));
        },
      });
      if (published.version.number === 1) captureProductEvent("waka_artifact_created", {
        userId: actor.userId, orgId: actor.organizationId, source: "agent", key: published.doc.id, at: published.version.createdAt,
      }, { kind: "doc", visibility: published.doc.visibility, source_format: "app" });
      return published;
    } catch (error) {
      if (error instanceof DocError) throw error;
      const reason = error instanceof SiteError || error instanceof SiteSqlError ? error.message : "Could not confirm Site publication.";
      throw new SiteError(reason + (!input.docId ? ` Retry with docId ${doc.id} and expectedVersion 0.` : ""));
    }
  });
  if (!result.acquired) throw new SiteError("Another publication or team deletion is in progress. Try again later.");
  return result.value;
}
