import { createHmac, randomBytes } from "node:crypto";
import { createEventTrigger, deleteDoc, docDataFingerprint, docDataSources, openChannelSecret, requireDocDataConfirmed, sha256Hex, type EventDelivery, db, DocError, SiteSqlError, publishDoc, readDoc, reserveSiteDoc, siteDatabase, sitePreviewUrl, siteUrl, tables, transaction, withSiteLock,
  type BlobStore, type Database, type DocActor, type DocAsset, type DocDataSource, type SitePerson } from "@waka/db";
import { isPlaceholderEmail } from "@waka/db/placeholder-email";
import { and, eq, like, lt } from "drizzle-orm";
import { z } from "zod";
import { siteSsoSecret } from "./site-sso-secret";
import { appBaseURL, authBaseURL } from "../auth/origin";
import { inboundUrl } from "../event-links";
import { captureProductEvent } from "../analytics/product-server";
import { workspaceBlobStore } from "./blob-runtime";
import { siteFileSecret } from "./site-file-api";
import { siteDataSecret } from "./site-data-api";
import { SiteError, siteHosting, siteSettings, sitesEnabledForOrg, sitesMaxPerOrg } from "./site-hosting";
import { packSite, requireSiteLiveDataNames, siteFiles, unpackSite } from "./site-source";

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

async function managerReaders(doc: Doc, tx: Database, excludeUser?: string) {
  const members = await tx.query.member.findMany({ where: { organizationId: doc.organizationId }, with: { user: {
    columns: { name: true, email: true, emailVerified: true },
  } } });
  return members.filter(m => m.userId !== excludeUser && m.user.emailVerified && !isPlaceholderEmail(m.user.email)
    && (m.role === "admin" || m.userId === doc.createdByUserId))
    .map(m => ({ email: m.user.email.toLowerCase(), name: m.user.name }));
}

export async function syncSite(doc: Doc, tx: Database, excludeUser?: string) {
  const host = hosting();
  const uri = await host.neon.connection(doc.id);
  await siteDatabase(uri).sync(await teamReaders(doc, tx, excludeUser));
  const previewUri = await host.neon.previewConnection(doc.id);
  if (previewUri) await siteDatabase(previewUri).sync(await managerReaders(doc, tx, excludeUser), [], [], undefined, { clearClients: true });
}

export async function sitesForMaintenance(tx: Database, organizationId?: string) {
  // A first publication can go live and then fail to save its version. Its Doc has none, but people may already sign in.
  return tx.query.doc.findMany({ where: { ...(organizationId && { organizationId }), OR: [{ versions: { sourceFormat: "app" } }, { NOT: { versions: true } }] },
    with: { versions: { limit: 1, columns: { id: true } } }, orderBy: { id: "asc" } });
}

async function publishedSitesCount(organizationId: string, tx: Database = db) {
  const rows = await tx.query.doc.findMany({
    where: { organizationId, versions: { sourceFormat: "app" } },
    columns: { id: true },
  });
  return rows.length;
}

export async function assertTeamSiteLimit(organizationId: string, tx: Database = db) {
  const limit = sitesMaxPerOrg();
  if (limit === null) return;
  const count = await publishedSitesCount(organizationId, tx);
  if (count >= limit) {
    throw new SiteError(`This team has reached its limit of ${limit} Sites with sign-in. Delete an unused Site before creating another.`);
  }
}

export async function syncTeamSites(organizationId: string, tx: Database, excludeUser?: string) {
  for (const { id, versions } of await sitesForMaintenance(tx, organizationId)) {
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
  const cache = tables.chatStateCache;
  await db.delete(cache).where(and(like(cache.keyPrefix, "site-otp:%"), lt(cache.expiresAt, new Date())));
  for (const org of new Set((await sitesForMaintenance(db)).map(doc => doc.organizationId))) {
    await refreshTeamSites(org);
  }
}

async function removeSite(doc: Doc) {
  try { await hosting().remove(doc.id); }
  catch { throw new DocError("site_removal_failed_retry"); }
  await db.delete(tables.docDomain).where(and(eq(tables.docDomain.organizationId, doc.organizationId), eq(tables.docDomain.docId, doc.id)));
}

/** Delete a Doc or Site, holding the per-Site lock for Sites so deletion never races an in-flight build or preview. */
export async function deleteDocSafely(
  actor: DocActor,
  docId: string,
  blobs: BlobStore,
  confirmed?: { title: string; visibility: string },
) {
  const version = await db.query.docVersion.findFirst({ where: { docId }, columns: { sourceFormat: true } });
  const run = () => deleteDoc(actor, docId, blobs, confirmed, removeSite);
  if (version && version.sourceFormat !== "app") return run();
  const locked = await withSiteLock(actor.organizationId, docId, run);
  if (!locked.acquired) throw new SiteError("Another publication or team deletion is in progress. Try again later.");
  return locked.value;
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

async function siteWebhook(tx: Database, doc: Doc, actor: DocActor, delivery: EventDelivery, first: boolean, webhookSecret?: string) {
  const id = "site_" + doc.id;
  if (first) await createEventTrigger(actor, { id, kind: "webhook", name: doc.title, authMode: "hmac_sha256", webhookSecret },
    { ...delivery, title: doc.title, handlerType: "script", scriptSource: notify, instruction: "Share Site updates in chat." }, undefined, tx);
  const source = await tx.query.eventSource.findFirst({ where: { organizationId: doc.organizationId, id, kind: "webhook" },
    columns: { webhookSecretSealed: true } });
  if (!source?.webhookSecretSealed) throw new SiteError("Site message source unavailable.");
  return { WAKA_EVENT_URL: inboundUrl(id), WAKA_EVENT_SECRET: openChannelSecret(source.webhookSecretSealed) };
}

async function prepareSiteWebhook(doc: Doc, first: boolean) {
  const id = "site_" + doc.id;
  if (first) {
    const secret = randomBytes(32).toString("hex");
    return { env: { WAKA_EVENT_URL: inboundUrl(id), WAKA_EVENT_SECRET: secret }, pendingSecret: secret };
  }
  const source = await db.query.eventSource.findFirst({ where: { organizationId: doc.organizationId, id, kind: "webhook" },
    columns: { webhookSecretSealed: true } });
  if (!source?.webhookSecretSealed) throw new SiteError("Site message source unavailable.");
  return { env: { WAKA_EVENT_URL: inboundUrl(id), WAKA_EVENT_SECRET: openChannelSecret(source.webhookSecretSealed) }, pendingSecret: undefined };
}

function validSiteTitle(title: string) {
  const value = title.trim();
  if (!value || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) throw new DocError("invalid_doc");
  return value;
}

const sitePreviewMetaSchema = z.object({
  baseVersion: z.number().int().positive(),
  baseTitle: z.string().trim().min(1).max(200).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  changes: z.string().min(1).max(300),
  sourceSha256: z.string().regex(/^[0-9a-f]{64}$/),
  deploymentId: z.string().regex(/^[\w-]+$/),
  previewUrl: z.url(),
  createdByUserId: z.string().min(1),
  createdAt: z.string().min(1),
});
type SitePreviewMeta = z.infer<typeof sitePreviewMetaSchema>;

const previewMetaKey = (organizationId: string, docId: string) => `${organizationId}/docs/${docId}/preview.json`;
const previewSourceKey = (organizationId: string, docId: string) => `${organizationId}/docs/${docId}/preview.tgz`;

export async function readSitePreview(blobs: BlobStore | null | undefined, organizationId: string, docId: string): Promise<SitePreviewMeta | null> {
  if (!blobs) return null;
  const raw = await blobs.get(previewMetaKey(organizationId, docId)).catch(() => null);
  if (!raw) return null;
  try {
    const parsed = sitePreviewMetaSchema.safeParse(JSON.parse(new TextDecoder().decode(raw)));
    if (!parsed.success || parsed.data.previewUrl !== sitePreviewUrl(docId)) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

export async function clearSitePreviewBlobs(blobs: BlobStore | null | undefined, organizationId: string, docId: string) {
  if (!blobs) return;
  await Promise.all([
    blobs.delete(previewMetaKey(organizationId, docId)).catch(() => {}),
    blobs.delete(previewSourceKey(organizationId, docId)).catch(() => {}),
  ]);
}

async function cleanupPreviewBestEffort(blobs: BlobStore, organizationId: string, docId: string) {
  const existing = await readSitePreview(blobs, organizationId, docId);
  await clearSitePreviewBlobs(blobs, organizationId, docId);
  await hosting().removePreview(docId, existing?.deploymentId).catch(() => {});
}

async function setAuthAppNameBestEffort(
  host: ReturnType<typeof hosting>,
  docId: string,
  title: string,
  target: "production" | "preview",
) {
  try {
    await host.neon.setAuthAppName(docId, title, target);
  } catch (error) {
    console.warn("Failed to update Site auth application name", {
      docId,
      target,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function createSitePreview(input: {
  actor: DocActor; docId: string; expectedVersion: number; changes: string; title?: string;
  files: DocAsset[]; blobs?: BlobStore;
}) {
  const { actor, docId, expectedVersion, changes } = input;
  if (!await sitesEnabledForOrg(actor.organizationId)) throw new SiteError("Sites with sign-in are not enabled for this team.");
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw new DocError("invalid_doc");
  const requestedTitle = input.title !== undefined ? validSiteTitle(input.title) : undefined;
  const blobs = input.blobs ?? workspaceBlobStore();
  const host = hosting();
  const files = siteFiles(input.files);
  const source = await packSite(files);
  const sourceSha256 = sha256Hex(source);
  const result = await withSiteLock(actor.organizationId, docId, async () => {
    const found = await managedSite(actor, docId);
    if (found.currentVersion !== expectedVersion) throw new DocError("version_conflict");
    requireSiteLiveDataNames(files, await docDataSources(found.currentVersionId));
    const doc = found.doc;
    const previewTitle = requestedTitle && requestedTitle !== doc.title ? requestedTitle : undefined;
    const stale = await readSitePreview(blobs, actor.organizationId, doc.id);
    // Clear any prior preview metadata before deleting its branch so a failed rebuild never leaves a stale card.
    await clearSitePreviewBlobs(blobs, actor.organizationId, doc.id);
    if (stale) await host.removePreview(doc.id, stale.deploymentId).catch(() => {});
    let deployment: { deploymentId: string; url: string } | undefined;
    try {
      const { auth, uri } = await host.neon.createPreview(doc.id);
      const database = siteDatabase(uri);
      await database.migrate(files);
      // Commit the manager-only sign-in list before the build so team membership changes never block on build time.
      await database.sync(await managerReaders(doc, db), [], [], undefined, { clearClients: true });
      deployment = await host.deployPreview(doc.id, files, {
        WAKA_SITE_TITLE: previewTitle ?? doc.title,
        WAKA_SITE_PREVIEW: "1",
        DATABASE_URL: database.connection,
        NEON_AUTH_BASE_URL: auth,
        NEON_AUTH_COOKIE_SECRET: createHmac("sha256", uri).update("preview-cookie:" + doc.id).digest("hex"),
      });
      // Re-sync managers after the build so any admin demoted or removed during the build loses preview access.
      await database.sync(await managerReaders(doc, db), [], [], undefined, { clearClients: true });
    } catch (error) {
      await host.removePreview(doc.id, deployment?.deploymentId).catch(() => {});
      throw error;
    }
    const meta: SitePreviewMeta = {
      baseVersion: expectedVersion,
      ...(previewTitle ? { baseTitle: doc.title, title: previewTitle } : {}),
      changes,
      sourceSha256,
      deploymentId: deployment.deploymentId,
      previewUrl: deployment.url,
      createdByUserId: actor.userId,
      createdAt: new Date().toISOString(),
    };
    await blobs.put(previewSourceKey(actor.organizationId, doc.id), source);
    await blobs.put(previewMetaKey(actor.organizationId, doc.id), Buffer.from(JSON.stringify(meta)));
    await setAuthAppNameBestEffort(host, doc.id, previewTitle ?? doc.title, "preview");
    return meta;
  });
  if (!result.acquired) throw new SiteError("Another publication or team deletion is in progress. Try again later.");
  return result.value;
}

export async function promoteSitePreview(input: {
  actor: DocActor; docId: string; expectedVersion?: number; expectedSourceSha256?: string; blobs?: BlobStore;
}) {
  const { actor, docId, expectedVersion, expectedSourceSha256 } = input;
  if (!await sitesEnabledForOrg(actor.organizationId)) throw new SiteError("Sites with sign-in are not enabled for this team.");
  const blobs = input.blobs ?? workspaceBlobStore();
  const found = await managedSite(actor, docId);
  if (expectedVersion !== undefined && found.currentVersion !== expectedVersion) throw new DocError("version_conflict");
  const meta = await readSitePreview(blobs, actor.organizationId, docId);
  if (!meta) throw new DocError("not_found");
  if (meta.baseVersion !== found.currentVersion) throw new DocError("version_conflict");
  if (meta.baseTitle !== undefined && meta.baseTitle !== found.doc.title) throw new DocError("version_conflict");
  if (expectedSourceSha256 !== undefined && meta.sourceSha256 !== expectedSourceSha256) throw new DocError("version_conflict");
  const source = await blobs.get(previewSourceKey(actor.organizationId, docId));
  if (!source || sha256Hex(source) !== meta.sourceSha256) throw new DocError("missing_file");
  const files = await unpackSite(source);
  const published = await publishSite({ actor, docId, expectedVersion: meta.baseVersion, title: meta.title, files, blobs });
  return { ...published, changes: meta.changes };
}

export async function discardSitePreview(input: { actor: DocActor; docId: string; blobs?: BlobStore }) {
  const { actor, docId } = input;
  const blobs = input.blobs ?? workspaceBlobStore();
  const result = await withSiteLock(actor.organizationId, docId, async () => {
    await managedSite(actor, docId);
    const meta = await readSitePreview(blobs, actor.organizationId, docId);
    await hosting().removePreview(docId, meta?.deploymentId);
    await clearSitePreviewBlobs(blobs, actor.organizationId, docId);
    return { discarded: Boolean(meta) };
  });
  if (!result.acquired) throw new SiteError("Another publication or team deletion is in progress. Try again later.");
  return result.value;
}

export async function publishSite(input: {
  actor: DocActor; docId?: string; expectedVersion?: number; title?: string;
  files: DocAsset[]; people?: SitePerson[]; blobs?: BlobStore; restore?: boolean; delivery?: EventDelivery;
  data?: DocDataSource[]; confirmData?: string; restoredVersionId?: string;
}) {
  const { actor, expectedVersion, people = [] } = input;
  if (!await sitesEnabledForOrg(actor.organizationId)) throw new SiteError("Sites with sign-in are not enabled for this team.");
  const host = hosting();
  const blobs = input.blobs ?? workspaceBlobStore();
  const files = siteFiles(input.files);
  const source = await packSite(files);
  const needsQuota = sitesMaxPerOrg() !== null && (!input.docId || expectedVersion === 0);
  const lockId = needsQuota ? `quota:${actor.organizationId}` : (input.docId ?? null);
  const result = await withSiteLock(actor.organizationId, lockId, async () => {
    let doc: Doc;
    let currentVersionId: string | null = null;
    let targetTitle: string;
    if (input.docId) {
      if (expectedVersion === undefined || (expectedVersion === 0 && input.title !== undefined)) throw new DocError("invalid_doc");
      const requestedTitle = input.title !== undefined ? validSiteTitle(input.title) : undefined;
      if (expectedVersion === 0) {
        await assertTeamSiteLimit(actor.organizationId);
        const pending = await db.query.doc.findFirst({ where: { id: input.docId, organizationId: actor.organizationId, createdByUserId: actor.userId } });
        if (!pending) throw new DocError("not_found");
        doc = pending;
      } else {
        const found = await managedSite(actor, input.docId);
        if (found.currentVersion !== expectedVersion) throw new DocError("version_conflict");
        doc = found.doc;
        currentVersionId = found.currentVersionId;
      }
      targetTitle = requestedTitle ?? doc.title;
    } else {
      if (!input.title || expectedVersion !== undefined) throw new DocError("invalid_doc");
      await assertTeamSiteLimit(actor.organizationId);
      doc = await reserveSiteDoc(actor, input.title);
      targetTitle = doc.title;
    }
    if (doc.visibility === "public") throw new DocError("site_requires_sign_in");
    const currentSources = currentVersionId ? await docDataSources(currentVersionId) : [];
    const effectiveSources = input.data ?? currentSources;
    if (!input.restore) {
      requireSiteLiveDataNames(files, effectiveSources);
    }
    const url = siteUrl(doc.id);
    const title = targetTitle.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    const bytes = Buffer.from(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><a href="${url}">${title}</a></body></html>`);
    async function verifyLiveDataApproval(tx: Database, target: Doc, latestVersionId: string | null) {
      const lockedCurrent = latestVersionId ? await docDataSources(latestVersionId, tx) : [];
      const lockedData = input.data ?? lockedCurrent;
      if (docDataFingerprint(lockedData) === docDataFingerprint(lockedCurrent)) return;
      const memberIds = target.visibility === "specific"
        ? (await tx.query.docMemberAccess.findMany({ where: { organizationId: actor.organizationId, docId: target.id }, columns: { memberId: true } })).map(row => row.memberId)
        : [];
      await requireDocDataConfirmed(tx, actor, input.restoredVersionId ?? latestVersionId, lockedData, target.visibility, memberIds, input.confirmData);
    }
    try {
      // Fail fast on missing/unauthorized live-data confirmation before creating Neon resources or running migrations.
      await verifyLiveDataApproval(db, doc, currentVersionId);
      const { env: webhookEnv, pendingSecret } = await prepareSiteWebhook(doc, !expectedVersion);
      const auth = await host.neon.create(doc.id);
      const uri = await host.neon.connection(doc.id);
      const database = siteDatabase(uri);
      if (!input.restore) await database.migrate(files);
      // Validate live-data approval/ownership and sync the current team list inside one Doc FOR UPDATE
      // transaction right before the build so concurrent member removals or sharing changes serialize cleanly
      // and never get overwritten by a stale list, while keeping the slow external build outside the lock.
      await transaction(async tx => {
        const [locked] = await tx.select().from(tables.doc)
          .where(and(eq(tables.doc.id, doc.id), eq(tables.doc.organizationId, actor.organizationId))).for("update");
        if (!locked) throw new DocError("not_found");
        if (locked.title !== doc.title) throw new DocError("version_conflict");
        if (locked.visibility === "public") throw new DocError("site_requires_sign_in");
        const latest = await tx.query.docVersion.findFirst({ where: { docId: doc.id }, orderBy: { number: "desc" } });
        if ((latest?.number ?? 0) !== (expectedVersion ?? 0)) throw new DocError("version_conflict");
        await verifyLiveDataApproval(tx, locked, latest?.id ?? null);
        const currentTeam = await teamReaders(locked, tx);
        if (people.length) {
          const teamEmails = new Set(currentTeam.map(person => person.email.toLowerCase()));
          if (people.some(person => teamEmails.has(person.email.toLowerCase()))) {
            throw new SiteSqlError("A team member cannot also be a client.");
          }
        }
        await database.sync(currentTeam);
      }, { timeout: 240_000 });
      const dataSecret = siteDataSecret(doc.id);
      const ssoSecret = siteSsoSecret(doc.id);
      const fileSecret = siteFileSecret(doc.id);
      const deployed = await host.deploy(doc.id, files, {
        ...webhookEnv, WAKA_SITE_TITLE: targetTitle,
        DATABASE_URL: database.connection, NEON_AUTH_BASE_URL: auth,
        NEON_AUTH_COOKIE_SECRET: createHmac("sha256", uri).update("cookie:" + doc.id).digest("hex"),
        ...(ssoSecret && {
          WAKA_SITE_ID: doc.id,
          WAKA_SSO_URL: new URL(`/api/sites/${doc.id}/open`, authBaseURL()).href,
          WAKA_SSO_SECRET: ssoSecret,
        }),
        ...(fileSecret && {
          WAKA_FILES_URL: `${appBaseURL()}/api/sites/${doc.id}/files`,
          WAKA_FILES_SECRET: fileSecret,
        }),
        ...(dataSecret && {
          WAKA_DATA_URL: `${appBaseURL()}/api/sites/${doc.id}/data`,
          WAKA_DATA_SECRET: dataSecret,
        }),
      });
      let published;
      try {
        published = await publishDoc({
          actor, blobs, docId: doc.id, expectedVersion: expectedVersion ?? 0,
          source, sourceFormat: "app", bytes, assets: [], forceVersion: true,
          data: input.data, confirmData: input.confirmData, restoredVersionId: input.restoredVersionId,
          async deploySite(locked, tx) {
            // Always verify against the previous title so a concurrent rename never gets silently overwritten.
            if (locked.title !== doc.title) throw new DocError("version_conflict");
            let current = locked;
            if (targetTitle !== locked.title) {
              const [renamed] = await tx.update(tables.doc).set({ title: targetTitle }).where(eq(tables.doc.id, locked.id)).returning();
              if (!renamed) throw new DocError("not_found");
              current = renamed;
            }
            if (!expectedVersion) await siteWebhook(tx, current, actor, input.delivery ?? { deliveryChannel: "web" }, true, pendingSecret);
            // Re-sync the latest team readers together with new client invitations after the build succeeds.
            await database.sync(await teamReaders(current, tx), people, []);
            return current;
          },
        });
      } catch (commitError) {
        // Only roll back when we confirm the new version did not commit (a lost COMMIT response may have saved it).
        const after = await db.query.docVersion.findFirst({ where: { docId: doc.id }, orderBy: { number: "desc" }, columns: { number: true } })
          .then(row => row?.number ?? 0, () => null);
        if (after === (expectedVersion ?? 0)) {
          await host.rollback(doc.id, deployed).catch(() => {});
        }
        throw commitError;
      }
      await cleanupPreviewBestEffort(blobs, actor.organizationId, doc.id);
      await setAuthAppNameBestEffort(host, doc.id, published.doc.title, "production");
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
