import type { BlobHead, BlobStore } from "./blob-store";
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
export { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestSession, makeTestUser, behindTransactionPooler, seedWebConversation, webConversation } from "./test-helpers";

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

  async *list(prefix: string, options: { limit?: number; after?: string } = {}): AsyncIterable<ObjectInfo> {
    const keys = [...this.#objects.keys()].filter((key) => key.startsWith(prefix) && (options.after === undefined || key > options.after)).sort();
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

  async listDirectoryPage(prefix: string, after?: string) {
    const all = await this.listDirectory(prefix);
    const keys = [...all.prefixes, ...all.objects.map(item => item.key)].sort().filter(key => after === undefined || key > after);
    const selected = new Set(keys.slice(0, 100));
    return { objects: all.objects.filter(item => selected.has(item.key)), prefixes: all.prefixes.filter(key => selected.has(key)), next: keys.length > 100 ? keys[99] : null };
  }
}

function metaOf(key: string, stored: Stored): ObjectMeta {
  return { key, size: stored.bytes.byteLength, etag: stored.etag, mtime: stored.mtime, contentType: stored.contentType, metadata: { ...stored.metadata } };
}

// Site fixtures need a separate public schema and cluster-local login roles.
export { Client as TestClient } from "pg";
