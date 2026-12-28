import { and, eq, inArray, lt, ne, sql } from "drizzle-orm";

import { db, type Database } from "./client";
import { DOC_DATA_MAX_AGE_MS, type DocDataError, type DocDataRecord, type DocDataSource } from "./doc-data";
import { docVersionSource as source } from "./schema";

type Key = Pick<DocDataRecord, "versionId" | "name">;
type DocDataResult = { nextAttemptAt: Date } & ({ data: string; fetchedAt: Date; lastError: null } | { lastError: DocDataError });

const is = ({ versionId, name }: Key) => and(eq(source.versionId, versionId), eq(source.name, name));
const nothing = { data: null, fetchedAt: null };

/** Which of these versions have sources. */
export async function liveDocVersions(versionIds: string[]) {
  if (!versionIds.length) return new Set<string>();
  return new Set((await db.selectDistinct({ id: source.versionId }).from(source).where(inArray(source.versionId, versionIds))).map(row => row.id));
}

export function docDataSources(versionId: string, client: Database = db): Promise<DocDataRecord[]> {
  return client.select().from(source).where(eq(source.versionId, versionId)).orderBy(source.name);
}

/** Attach sources to a new version and erase the rows of the one it replaces, in the publication's transaction. */
export async function saveDocDataSources(tx: Database, versionId: string, sources: readonly DocDataSource[], replacedVersionId?: string) {
  const now = new Date();
  // A new nextAttemptAt also drops a refresh in flight. See settleDocData.
  if (replacedVersionId) await tx.update(source).set({ ...nothing, lastError: null, nextAttemptAt: now }).where(eq(source.versionId, replacedVersionId));
  if (sources.length) await tx.insert(source).values(sources.map(({ name, memberId, connectionId, customApiId, mcpServerId, operation, input, selection, refreshMinutes }) => ({
    versionId, name, memberId, connectionId, customApiId, mcpServerId, operation, input, selection, refreshMinutes, nextAttemptAt: now,
  })));
}

/** Take the refresh when nobody else has. A version that was replaced meanwhile cannot be refreshed again. */
export async function claimDocData(record: Key & Pick<DocDataRecord, "nextAttemptAt">, until: Date) {
  const { rowCount } = await db.update(source).set({ nextAttemptAt: until }).where(and(is(record), eq(source.nextAttemptAt, record.nextAttemptAt), sql`NOT EXISTS (
    SELECT 1 FROM doc_version own JOIN doc_version newer ON newer."docId" = own."docId" AND newer.number > own.number WHERE own.id = ${record.versionId})`));
  return rowCount === 1;
}

/** Save a finished refresh while the claim is still this one. False means the source was stopped or replaced during the read. */
export async function settleDocData(record: Key, claim: Date, result: DocDataResult) {
  const { rowCount } = await db.update(source).set(result).where(and(is(record), eq(source.nextAttemptAt, claim)));
  return rowCount === 1;
}

function erase(client: Database, where: ReturnType<typeof and>) {
  return client.update(source).set({ ...nothing, lastError: "not_allowed", nextAttemptAt: new Date() }).where(where);
}

export async function eraseDocData(record: Key) {
  await erase(db, is(record));
}

/**
 * The stops below run in the transaction that takes a permission away, so the rows are gone when it commits. Every view
 * checks the permission again. Deleting an account, a member or a Doc deletes the sources through their foreign keys.
 */
export async function stopConnectionDocData(tx: Database, connectionId: string, stop: { actionIds: string[] } | { ownerMemberId: string }) {
  await erase(tx, and(eq(source.connectionId, connectionId), "actionIds" in stop ? inArray(source.operation, stop.actionIds) : ne(source.memberId, stop.ownerMemberId)));
}

/** Someone else signs in to the account. Nobody approved showing what that sign-in can read, as with a moved service below. */
export async function dropConnectionDocData(tx: Database, connectionId: string) {
  await tx.delete(source).where(eq(source.connectionId, connectionId));
}

/** `replaced` is another host or sign-in under the same name. Nobody approved reading that, so the sources go too. */
export async function stopServiceDocData(tx: Database, service: { customApiId: string } | { mcpServerId: string }, replaced = false) {
  const where = "customApiId" in service ? eq(source.customApiId, service.customApiId) : eq(source.mcpServerId, service.mcpServerId);
  if (replaced) await tx.delete(source).where(where);
  else await erase(tx, where);
}

/** Rows older than seven days are never shown. The daily cleanup erases them. */
export async function pruneDocData(now = new Date()) {
  const { rowCount } = await db.update(source).set(nothing).where(lt(source.fetchedAt, new Date(now.getTime() - DOC_DATA_MAX_AGE_MS)));
  return rowCount ?? 0;
}
