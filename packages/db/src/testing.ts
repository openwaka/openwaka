import type { TestContext } from "node:test";

import type { BlobHead, BlobStore } from "./blob-store";
import type { DocDataRecord, DocDataSource, DocDataStore } from "./doc-data";
import { docDataStore } from "./doc-data-store";
import {
  contentEtag,
  directoryOf,
  ObjectTooLargeError,
  type ObjectCopyOptions,
  type ObjectCopyResult,
  type ObjectDirectory,
  type ObjectInfo,
  type ObjectMeta,
  type ObjectPutOptions,
  type ObjectPutResult,
  type ObjectStore,
  type ObjectStreamOptions,
} from "./object-store";

export { clearObjectCache } from "./fs/object-cache";
export { zipFixture } from "./zip-fixture";
export { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestSession, makeTestUser } from "./test-helpers";

/** Keep live data in memory for one test, with the same compare-and-set rules as the table. */
export function memoryDocData(t: TestContext) {
  const rows: DocDataRecord[] = [];
  const find = ({ versionId, name }: Pick<DocDataRecord, "versionId" | "name">) => rows.find(row => row.versionId === versionId && row.name === name);
  const empty = { data: null, fetchedAt: null, lastError: null };
  const memory: DocDataStore = {
    live: async ids => new Set(rows.map(row => row.versionId).filter(id => ids.includes(id))),
    list: async versionId => rows.filter(row => row.versionId === versionId).map(row => ({ ...row })),
    async save(_tx, versionId, sources, replacedVersionId) {
      for (const row of rows) if (row.versionId === replacedVersionId) Object.assign(row, empty, { nextAttemptAt: new Date() });
      rows.push(...sources.map(({ name, memberId, connectionId, customApiId, mcpServerId, operation, input, selection, refreshMinutes }: DocDataSource) => ({
        versionId, name, memberId, connectionId, customApiId, mcpServerId, operation, input, selection, refreshMinutes, ...empty, nextAttemptAt: new Date(0),
      })));
    },
    async claim(source, until) {
      const row = find(source);
      if (row?.nextAttemptAt.getTime() !== source.nextAttemptAt.getTime()) return false;
      row.nextAttemptAt = until;
      return true;
    },
    async settle(source, claim, result) {
      const row = find(source);
      if (row?.nextAttemptAt.getTime() !== claim.getTime()) return false;
      Object.assign(row, result);
      return true;
    },
    async erase(source, now) { Object.assign(find(source) ?? {}, empty, { nextAttemptAt: now, lastError: "not_allowed" }); },
  };
  for (const method of ["live", "list", "save", "claim", "settle", "erase"] as const) t.mock.method(docDataStore, method, memory[method]);
  return rows;
}

export class MemoryBlobStore implements BlobStore {
  readonly #objects = new Map<string, Uint8Array>();
  readonly #files = new MemoryObjectStore();

  objects(): ObjectStore {
    return this.#files;
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    this.#objects.set(key, Buffer.from(bytes));
  }

  async get(key: string): Promise<Uint8Array | null> {
    const found = this.#objects.get(key);
    return found ? Buffer.from(found) : null;
  }

  async head(key: string): Promise<BlobHead | null> {
    const found = this.#objects.get(key);
    return found ? { byteSize: found.byteLength } : null;
  }

  async delete(key: string): Promise<void> {
    this.#objects.delete(key);
  }
}

type Stored = { bytes: Uint8Array; etag: string; mtime: Date; contentType: string; metadata: Record<string, string> };

/** In process, for tests. */
export class MemoryObjectStore implements ObjectStore {
  readonly #objects = new Map<string, Stored>();

  async openStream(key: string, signal?: AbortSignal, options?: ObjectStreamOptions) {
    signal?.throwIfAborted();
    const found = this.#objects.get(key);
    if (!found) return null;
    if (options?.ifMatch !== undefined && found.etag !== options.ifMatch) return null;
    const range = options?.range;
    if (range) {
      if (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 0 || range.end < range.start || range.end >= found.bytes.byteLength) {
        return null;
      }
      const slice = found.bytes.subarray(range.start, range.end + 1);
      return { body: new Blob([Buffer.from(slice)]).stream(), size: slice.byteLength, etag: found.etag };
    }
    return { body: new Blob([Buffer.from(found.bytes)]).stream(), size: found.bytes.length, etag: found.etag };
  }

  async get(key: string, signal?: AbortSignal, ifMatch?: string, maxBytes?: number) {
    signal?.throwIfAborted();
    const found = this.#objects.get(key);
    if (ifMatch !== undefined && found?.etag !== ifMatch) return null;
    if (!found) return null;
    if (maxBytes !== undefined && found.bytes.byteLength > maxBytes) throw new ObjectTooLargeError(maxBytes);
    return { bytes: Buffer.from(found.bytes), meta: metaOf(key, found) };
  }

  async getUnlessMatch(key: string, etag: string, maxBytes?: number) {
    const found = this.#objects.get(key);
    if (!found) return null;
    if (found.etag === etag) return "unchanged" as const;
    if (maxBytes !== undefined && found.bytes.byteLength > maxBytes) throw new ObjectTooLargeError(maxBytes);
    return { bytes: Buffer.from(found.bytes), meta: metaOf(key, found) };
  }

  async head(key: string) {
    const found = this.#objects.get(key);
    return found ? metaOf(key, found) : null;
  }

  async put(key: string, bytes: Uint8Array, options: ObjectPutOptions = {}): Promise<ObjectPutResult> {
    const current = this.#objects.get(key);
    if (options.ifAbsent && current) return { status: "precondition_failed" };
    if (options.ifMatch !== undefined && current?.etag !== options.ifMatch) return { status: "precondition_failed" };
    const etag = contentEtag(bytes);
    this.#objects.set(key, {
      bytes: Buffer.from(bytes),
      etag,
      mtime: new Date(),
      contentType: options.contentType ?? "application/octet-stream",
      metadata: { ...options.metadata },
    });
    return { status: "written", etag };
  }

  async delete(key: string): Promise<void> {
    this.#objects.delete(key);
  }

  async deleteMany(keys: string[]): Promise<void> {
    for (const key of keys) this.#objects.delete(key);
  }

  async copy(sourceKey: string, targetKey: string, options: ObjectCopyOptions = {}): Promise<ObjectCopyResult> {
    const source = this.#objects.get(sourceKey);
    if (!source) return { status: "missing" };
    if (options.ifSourceMatch !== undefined && source.etag !== options.ifSourceMatch) return { status: "precondition_failed" };
    this.#objects.set(targetKey, {
      bytes: Buffer.from(source.bytes),
      etag: source.etag,
      mtime: new Date(),
      contentType: options.replace?.contentType ?? source.contentType,
      metadata: { ...(options.replace?.metadata ?? source.metadata) },
    });
    return { status: "copied", etag: source.etag };
  }

  async *list(prefix: string, options: { limit?: number } = {}): AsyncIterable<ObjectInfo> {
    const keys = [...this.#objects.keys()].filter((key) => key.startsWith(prefix)).sort();
    let count = 0;
    for (const key of keys) {
      if (options.limit !== undefined && count >= options.limit) return;
      const found = this.#objects.get(key);
      if (!found) continue;
      count += 1;
      yield { key, size: found.bytes.byteLength, etag: found.etag, mtime: found.mtime };
    }
  }

  async listDirectory(prefix: string): Promise<ObjectDirectory> {
    return directoryOf(prefix, [...this.#objects].map(([key, found]) => ({ key, size: found.bytes.byteLength, etag: found.etag, mtime: found.mtime })));
  }
}

function metaOf(key: string, stored: Stored): ObjectMeta {
  return { key, size: stored.bytes.byteLength, etag: stored.etag, mtime: stored.mtime, contentType: stored.contentType, metadata: { ...stored.metadata } };
}
