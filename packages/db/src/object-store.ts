import { createHash } from "node:crypto";
import { link, mkdir, open, opendir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import path from "node:path";

import {
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";

/** What a listing says about one object. */
export type ObjectInfo = {
  key: string;
  size: number;
  /** Derived from the content, as S3 does: the same bytes give the same etag. The token for conditional writes. */
  etag: string;
  mtime: Date;
};

export type ObjectMeta = ObjectInfo & {
  contentType: string;
  /** Small string values stored with the object (lower-case keys). */
  metadata: Record<string, string>;
};

export type ObjectPutOptions = {
  signal?: AbortSignal;
  contentType?: string;
  metadata?: Record<string, string>;
  /** Write only if the object still has this etag. */
  ifMatch?: string;
  /** Write only if no object has this key. */
  ifAbsent?: boolean;
};

export type ObjectPutResult = { status: "written"; etag: string } | { status: "precondition_failed" };

export type ObjectCopyOptions = {
  /** Copy only if the source still has this etag. */
  ifSourceMatch?: string;
  /** Replace the content type and metadata instead of copying the source's. Give both. */
  replace?: { contentType: string; metadata: Record<string, string> };
};

export type ObjectCopyResult = { status: "copied"; etag: string } | { status: "missing" } | { status: "precondition_failed" };

/** One level under a prefix: the objects directly in it, and the prefixes one `/` further down. */
export type ObjectDirectory = { objects: ObjectInfo[]; prefixes: string[] };

export type ObjectDirectoryPage = ObjectDirectory & { next: string | null };

/** An inclusive byte range (`bytes=start-end`) requested from object storage. */
type ObjectRange = { start: number; end: number };

export type ObjectStreamOptions = {
  /** Inclusive byte range to stream from the store. */
  range?: ObjectRange;
  /** Stream only if the object still has this etag. */
  ifMatch?: string;
};

/** Raised when a bounded read stops before buffering an object larger than `maxBytes`. */
export class ObjectTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super("object_too_large");
    this.name = "ObjectTooLargeError";
  }
}

/**
 * Objects addressed by key, where the key is a path. Unlike `BlobStore` it can list a prefix and write
 * conditionally, which is what a filesystem laid out by path needs: the bucket is the directory tree.
 * There are no transactions: each call is atomic for one object only.
 */
export interface ObjectStore {
  openStream(key: string, signal?: AbortSignal, options?: ObjectStreamOptions): Promise<{ body: ReadableStream<Uint8Array>; size: number | undefined; etag?: string } | null>;
  /** With ifMatch, return null if the listed version is gone. With maxBytes, throw ObjectTooLargeError before buffering past the limit. */
  get(key: string, signal?: AbortSignal, ifMatch?: string, maxBytes?: number): Promise<{ bytes: Uint8Array; meta: ObjectMeta } | null>;
  /** As `get`, but answers "unchanged" without the bytes when the object still has this etag. */
  getUnlessMatch(key: string, etag: string, maxBytes?: number): Promise<{ bytes: Uint8Array; meta: ObjectMeta } | "unchanged" | null>;
  head(key: string): Promise<ObjectMeta | null>;
  put(key: string, bytes: Uint8Array, options?: ObjectPutOptions): Promise<ObjectPutResult>;
  /** Silent on a missing key. */
  delete(key: string): Promise<void>;
  deleteMany(keys: string[]): Promise<void>;
  /** Copies inside the store, without the bytes passing through this process. Overwrites the target. */
  copy(sourceKey: string, targetKey: string, options?: ObjectCopyOptions): Promise<ObjectCopyResult>;
  /** Every object whose key starts with the prefix, in key order. `limit` stops early, `after` starts past that key. */
  list(prefix: string, options?: { limit?: number; after?: string; signal?: AbortSignal }): AsyncIterable<ObjectInfo>;
  /** The objects and prefixes one level under `prefix`, which is empty or ends with `/`. Both in key order. */
  listDirectory(prefix: string): Promise<ObjectDirectory>;
  /** One bounded page in key order. The cursor is an exclusive key, scoped to this prefix. No snapshot across pages. */
  listDirectoryPage(prefix: string, after?: string): Promise<ObjectDirectoryPage>;
}

// Both the Node and Web queues must measure bytes to keep backpressure bounded.
function byteStream(source: Readable): ReadableStream<Uint8Array> {
  return Readable.toWeb(source, {
    strategy: { highWaterMark: 64 * 1024, size: (chunk: Uint8Array) => chunk.byteLength },
  }) as ReadableStream<Uint8Array>;
}

/** The etag of a single-part S3 object: the MD5 of its bytes, in quotes. */
export function contentEtag(bytes: Uint8Array): string {
  return `"${createHash("md5").update(bytes).digest("hex")}"`;
}

/** `listDirectory` for a store that can only enumerate keys. */
export function directoryOf(prefix: string, items: Iterable<ObjectInfo>): ObjectDirectory {
  const objects: ObjectInfo[] = [];
  const prefixes = new Set<string>();
  for (const item of items) {
    if (!item.key.startsWith(prefix)) continue;
    const rest = item.key.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash === -1) objects.push(item);
    else prefixes.add(prefix + rest.slice(0, slash + 1));
  }
  objects.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { objects, prefixes: [...prefixes].sort() };
}

async function discardBody(body: unknown): Promise<void> {
  if (!body) return;
  if (body instanceof Readable) {
    body.destroy();
    return;
  }
  if (typeof (body as { transformToWebStream?: () => ReadableStream<Uint8Array> }).transformToWebStream === "function") {
    await (body as { transformToWebStream: () => ReadableStream<Uint8Array> }).transformToWebStream().cancel().catch(() => {});
  }
}

async function readBoundedS3Body(
  body: { transformToByteArray: () => Promise<Uint8Array>; transformToWebStream: () => ReadableStream<Uint8Array> } | Readable | undefined,
  contentLength: number | undefined,
  maxBytes: number | undefined,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  if (maxBytes !== undefined && contentLength !== undefined && contentLength > maxBytes) {
    await discardBody(body);
    throw new ObjectTooLargeError(maxBytes);
  }
  if (maxBytes === undefined) {
    if (body instanceof Readable) {
      const chunks: Buffer[] = [];
      for await (const chunk of body) {
        signal?.throwIfAborted();
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return new Uint8Array(Buffer.concat(chunks));
    }
    return await body.transformToByteArray();
  }
  if (body instanceof Readable) {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const onAbort = () => {
      if (!body.destroyed) body.destroy();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      for await (const raw of body) {
        signal?.throwIfAborted();
        const chunk = raw instanceof Uint8Array ? raw : Buffer.from(raw);
        total += chunk.byteLength;
        if (total > maxBytes) {
          body.destroy();
          throw new ObjectTooLargeError(maxBytes);
        }
        chunks.push(chunk);
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return merged;
    } catch (error) {
      if (!body.destroyed) body.destroy();
      throw error;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }
  const stream = body.transformToWebStream();
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ObjectTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
}

/** One S3 bucket. Conditional writes use `If-Match` and `If-None-Match: *`, which S3 checks atomically. */
export class S3ObjectStore implements ObjectStore {
  constructor(
    private readonly bucket: string,
    private readonly client: Pick<S3Client, "send">,
  ) {}

  async openStream(key: string, signal?: AbortSignal, options?: ObjectStreamOptions) {
    const range = options?.range;
    if (range && (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 0 || range.end < range.start)) {
      return null;
    }
    try {
      const result = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Range: range ? `bytes=${range.start}-${range.end}` : undefined,
          IfMatch: options?.ifMatch,
        }),
        { abortSignal: signal },
      );
      if (!result.Body) return null;
      const body = result.Body instanceof Readable ? byteStream(result.Body) : result.Body.transformToWebStream();
      return { body, size: result.ContentLength, etag: result.ETag ?? undefined };
    } catch (error) {
      if (isMissing(error)) return null;
      if (options?.ifMatch !== undefined && isPreconditionFailed(error)) return null;
      if (range && statusOf(error).status === 416) return null;
      throw error;
    }
  }

  async get(key: string, signal?: AbortSignal, ifMatch?: string, maxBytes?: number) {
    try {
      const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key, IfMatch: ifMatch }), { abortSignal: signal });
      const bytes = await readBoundedS3Body(result.Body, result.ContentLength, maxBytes, signal);
      return {
        bytes,
        meta: {
          key,
          size: result.ContentLength ?? bytes.byteLength,
          etag: result.ETag ?? "",
          mtime: result.LastModified ?? new Date(0),
          contentType: result.ContentType ?? "application/octet-stream",
          metadata: result.Metadata ?? {},
        },
      };
    } catch (error) {
      if (isMissing(error) || (ifMatch !== undefined && isPreconditionFailed(error))) return null;
      throw error;
    }
  }

  async getUnlessMatch(key: string, etag: string, maxBytes?: number) {
    try {
      const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key, IfNoneMatch: etag }));
      const bytes = await readBoundedS3Body(result.Body, result.ContentLength, maxBytes);
      return {
        bytes,
        meta: {
          key,
          size: result.ContentLength ?? bytes.byteLength,
          etag: result.ETag ?? "",
          mtime: result.LastModified ?? new Date(0),
          contentType: result.ContentType ?? "application/octet-stream",
          metadata: result.Metadata ?? {},
        },
      };
    } catch (error) {
      // 304 has no body, so the SDK reports it as an error without a code.
      if (statusOf(error).status === 304) return "unchanged" as const;
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async head(key: string): Promise<ObjectMeta | null> {
    try {
      const result = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return {
        key,
        size: result.ContentLength ?? 0,
        etag: result.ETag ?? "",
        mtime: result.LastModified ?? new Date(0),
        contentType: result.ContentType ?? "application/octet-stream",
        metadata: result.Metadata ?? {},
      };
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async put(key: string, bytes: Uint8Array, options: ObjectPutOptions = {}): Promise<ObjectPutResult> {
    try {
      const result = await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: bytes,
          ContentType: options.contentType ?? "application/octet-stream",
          Metadata: options.metadata,
          IfMatch: options.ifMatch,
          IfNoneMatch: options.ifAbsent ? "*" : undefined,
        }),
        { abortSignal: options.signal },
      );
      return { status: "written", etag: result.ETag ?? "" };
    } catch (error) {
      if (isPreconditionFailed(error)) return { status: "precondition_failed" };
      // If-Match on a key that no longer exists is answered 404, not 412.
      if (options.ifMatch !== undefined && isMissing(error)) return { status: "precondition_failed" };
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async deleteMany(keys: string[]): Promise<void> {
    // S3 takes at most 1000 keys in one request.
    for (let start = 0; start < keys.length; start += 1000) {
      const batch = keys.slice(start, start + 1000);
      const result = await this.client.send(
        new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true } }),
      );
      const failed = result.Errors?.[0];
      if (failed) throw new Error(`s3_delete_failed ${failed.Code ?? "unknown"}`);
    }
  }

  async copy(sourceKey: string, targetKey: string, options: ObjectCopyOptions = {}): Promise<ObjectCopyResult> {
    try {
      const result = await this.client.send(
        new CopyObjectCommand({
          Bucket: this.bucket,
          Key: targetKey,
          // The source is a URL path: every segment is encoded, the slashes between them are not.
          CopySource: `${this.bucket}/${sourceKey.split("/").map(encodeURIComponent).join("/")}`,
          CopySourceIfMatch: options.ifSourceMatch,
          MetadataDirective: options.replace ? "REPLACE" : "COPY",
          ContentType: options.replace?.contentType,
          Metadata: options.replace?.metadata,
        }),
      );
      return { status: "copied", etag: result.CopyObjectResult?.ETag ?? "" };
    } catch (error) {
      if (isMissing(error)) return { status: "missing" };
      if (isPreconditionFailed(error)) return { status: "precondition_failed" };
      throw error;
    }
  }

  async *list(prefix: string, options: { limit?: number; after?: string; signal?: AbortSignal } = {}): AsyncIterable<ObjectInfo> {
    let token: string | undefined;
    let left = options.limit ?? Number.POSITIVE_INFINITY;
    do {
      if (left <= 0) return;
      const page = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token, StartAfter: token ? undefined : options.after, MaxKeys: Math.min(left, 1000) }),
        { abortSignal: options.signal },
      );
      for (const item of page.Contents ?? []) {
        if (item.Key === undefined) continue;
        if (left <= 0) return;
        left -= 1;
        yield { key: item.Key, size: item.Size ?? 0, etag: item.ETag ?? "", mtime: item.LastModified ?? new Date(0) };
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }

  async listDirectoryPage(prefix: string, after?: string): Promise<ObjectDirectoryPage> {
    const page = await this.client.send(new ListObjectsV2Command({
      Bucket: this.bucket, Prefix: prefix, Delimiter: "/", MaxKeys: 100, StartAfter: after,
    }));
    const objects = (page.Contents ?? []).flatMap(item => item.Key === undefined ? [] : [{
      key: item.Key, size: item.Size ?? 0, etag: item.ETag ?? "", mtime: item.LastModified ?? new Date(0),
    }]);
    const prefixes = (page.CommonPrefixes ?? []).flatMap(item => item.Prefix ? [item.Prefix] : []);
    // S3 sorts UTF-8 bytes, not JavaScript's UTF-16 code units (astral names differ).
    const last = [...objects.map(item => item.key), ...prefixes].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))).at(-1);
    return { objects, prefixes, next: page.IsTruncated && last ? last : null };
  }

  async listDirectory(prefix: string): Promise<ObjectDirectory> {
    const objects: ObjectInfo[] = [];
    const prefixes: string[] = [];
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, Delimiter: "/", ContinuationToken: token }),
      );
      for (const item of page.Contents ?? []) {
        if (item.Key === undefined) continue;
        objects.push({ key: item.Key, size: item.Size ?? 0, etag: item.ETag ?? "", mtime: item.LastModified ?? new Date(0) });
      }
      for (const item of page.CommonPrefixes ?? []) {
        if (item.Prefix) prefixes.push(item.Prefix);
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return { objects, prefixes };
  }
}

type LocalHeader = { key: string; etag: string; mtime: string; contentType: string; metadata: Record<string, string> };

/**
 * A directory on this machine, for local development and e2e, shared by the web and the agent. Not for production.
 *
 * Every object is one file named by the hash of its key: a line of JSON (key, etag, time, content type, metadata),
 * then the bytes. A file is written whole under a temporary name and then renamed or linked into place, so another
 * process never reads half of one. Listing reads the header of every file; that is fine at the size of a
 * development store. A conditional overwrite compares and then renames, which two processes can interleave.
 */
export class LocalDirObjectStore implements ObjectStore {
  /** Headers by file name, valid while the directory's modification time stays the same. */
  #scan: { stamp: number; headers: Map<string, LocalHeader & { size: number }> } | null = null;

  constructor(private readonly dir: string) {}

  #file(key: string): string {
    return path.join(this.dir, createHash("sha256").update(key, "utf8").digest("hex"));
  }

  async #openHeader(key: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const handle = await open(this.#file(key), "r").catch((error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    if (!handle) return null;
    try {
      const chunks: Buffer[] = [];
      const chunk = Buffer.alloc(4096);
      let offset = 0;
      for (;;) {
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset);
        if (!bytesRead) throw new Error("Missing local object header");
        const slice = chunk.subarray(0, bytesRead);
        const newline = slice.indexOf(10);
        if (newline >= 0) {
          chunks.push(Buffer.from(slice.subarray(0, newline)));
          const bodyStart = offset + newline + 1;
          const size = (await handle.stat()).size - bodyStart;
          const header = JSON.parse(Buffer.concat(chunks).toString("utf8")) as LocalHeader;
          return { handle, header, bodyStart, size };
        }
        if (offset + bytesRead > 64 * 1024) throw new Error("Local object header exceeded size limit");
        chunks.push(Buffer.from(slice));
        offset += bytesRead;
      }
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  async openStream(key: string, signal?: AbortSignal, options?: ObjectStreamOptions) {
    const opened = await this.#openHeader(key, signal);
    if (!opened) return null;
    const { handle, header, bodyStart, size } = opened;
    try {
      if (options?.ifMatch !== undefined && header.etag !== options.ifMatch) {
        await handle.close();
        return null;
      }
      const range = options?.range;
      if (range) {
        if (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 0 || range.end < range.start || range.end >= size) {
          await handle.close();
          return null;
        }
        signal?.throwIfAborted();
        const body = byteStream(handle.createReadStream({ start: bodyStart + range.start, end: bodyStart + range.end, signal }));
        return { body, size: range.end - range.start + 1, etag: header.etag };
      }
      signal?.throwIfAborted();
      const body = byteStream(handle.createReadStream({ start: bodyStart, signal }));
      return { body, size, etag: header.etag };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  async #readBody(handle: Awaited<ReturnType<typeof open>>, bodyStart: number, size: number, signal?: AbortSignal): Promise<Uint8Array> {
    const bytes = new Uint8Array(size);
    let offset = 0;
    while (offset < size) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, offset, size - offset, bodyStart + offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return offset === size ? bytes : bytes.subarray(0, offset);
  }

  async #read(key: string): Promise<{ header: LocalHeader; bytes: Uint8Array } | null> {
    let raw: Buffer;
    try {
      raw = await readFile(this.#file(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const split = raw.indexOf(0x0a);
    return { header: JSON.parse(raw.subarray(0, split).toString("utf8")) as LocalHeader, bytes: new Uint8Array(raw.subarray(split + 1)) };
  }

  async #write(header: LocalHeader, bytes: Uint8Array, exclusive: boolean): Promise<boolean> {
    await mkdir(this.dir, { recursive: true });
    const file = this.#file(header.key);
    const temp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    await writeFile(temp, Buffer.concat([Buffer.from(`${JSON.stringify(header)}\n`, "utf8"), bytes]));
    try {
      if (!exclusive) {
        await rename(temp, file);
        return true;
      }
      // link fails when the name is taken, which makes "create only if absent" atomic between processes.
      await link(temp, file);
      return true;
    } catch (error) {
      if (exclusive && (error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    } finally {
      await rm(temp, { force: true });
    }
  }

  async get(key: string, signal?: AbortSignal, ifMatch?: string, maxBytes?: number) {
    const opened = await this.#openHeader(key, signal);
    if (!opened) return null;
    try {
      const { handle, header, bodyStart, size } = opened;
      if (ifMatch !== undefined && header.etag !== ifMatch) return null;
      if (maxBytes !== undefined && size > maxBytes) throw new ObjectTooLargeError(maxBytes);
      const bytes = await this.#readBody(handle, bodyStart, size, signal);
      return { bytes, meta: localMeta(header, bytes.byteLength) };
    } finally {
      await opened.handle.close();
    }
  }

  async getUnlessMatch(key: string, etag: string, maxBytes?: number) {
    const opened = await this.#openHeader(key);
    if (!opened) return null;
    try {
      const { handle, header, bodyStart, size } = opened;
      if (header.etag === etag) return "unchanged" as const;
      if (maxBytes !== undefined && size > maxBytes) throw new ObjectTooLargeError(maxBytes);
      const bytes = await this.#readBody(handle, bodyStart, size);
      return { bytes, meta: localMeta(header, bytes.byteLength) };
    } finally {
      await opened.handle.close();
    }
  }

  async head(key: string): Promise<ObjectMeta | null> {
    const opened = await this.#openHeader(key);
    if (!opened) return null;
    try {
      return localMeta(opened.header, opened.size);
    } finally {
      await opened.handle.close();
    }
  }

  async put(key: string, bytes: Uint8Array, options: ObjectPutOptions = {}): Promise<ObjectPutResult> {
    const etag = contentEtag(bytes);
    const header: LocalHeader = {
      key,
      etag,
      mtime: new Date().toISOString(),
      contentType: options.contentType ?? "application/octet-stream",
      metadata: { ...options.metadata },
    };
    if (options.ifMatch !== undefined && (await this.#read(key))?.header.etag !== options.ifMatch) return { status: "precondition_failed" };
    const written = await this.#write(header, bytes, options.ifAbsent === true);
    return written ? { status: "written", etag } : { status: "precondition_failed" };
  }

  async delete(key: string): Promise<void> {
    await rm(this.#file(key), { force: true });
  }

  async deleteMany(keys: string[]): Promise<void> {
    for (const key of keys) await this.delete(key);
  }

  async copy(sourceKey: string, targetKey: string, options: ObjectCopyOptions = {}): Promise<ObjectCopyResult> {
    const source = await this.#read(sourceKey);
    if (!source) return { status: "missing" };
    if (options.ifSourceMatch !== undefined && source.header.etag !== options.ifSourceMatch) return { status: "precondition_failed" };
    await this.#write(
      {
        key: targetKey,
        etag: source.header.etag,
        mtime: new Date().toISOString(),
        contentType: options.replace?.contentType ?? source.header.contentType,
        metadata: { ...(options.replace?.metadata ?? source.header.metadata) },
      },
      source.bytes,
      false,
    );
    return { status: "copied", etag: source.header.etag };
  }

  async *list(prefix: string, options: { limit?: number; after?: string } = {}): AsyncIterable<ObjectInfo> {
    const { after } = options;
    const items = (await this.#all()).filter((item) => item.key.startsWith(prefix) && (after === undefined || item.key > after)).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    yield* items.slice(0, options.limit ?? items.length);
  }

  async listDirectory(prefix: string): Promise<ObjectDirectory> {
    return directoryOf(prefix, await this.#all());
  }

  async listDirectoryPage(prefix: string, after?: string): Promise<ObjectDirectoryPage> {
    // Local objects have hashed filenames. Scan headers, retaining only the first 101 distinct children,
    // rather than loading the store or its cached full listing into memory.
    const children = new Map<string, ObjectInfo | null>();
    const dir = await opendir(this.dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!dir) return { objects: [], prefixes: [], next: null };
    for await (const entry of dir) {
      if (!/^[0-9a-f]{64}$/.test(entry.name)) continue;
      const header = await readLocalHeader(path.join(this.dir, entry.name));
      if (!header?.key.startsWith(prefix)) continue;
      const slash = header.key.indexOf("/", prefix.length);
      const key = slash < 0 ? header.key : header.key.slice(0, slash + 1);
      if (after !== undefined && key <= after) continue;
      children.set(key, slash < 0 ? localMeta(header, header.size) : null);
      if (children.size > 101) children.delete([...children.keys()].sort().at(-1)!);
    }
    const keys = [...children.keys()].sort();
    const next = keys.length > 100 ? keys[99] : null;
    const objects: ObjectInfo[] = [], prefixes: string[] = [];
    for (const key of keys.slice(0, 100)) {
      const item = children.get(key);
      if (item) objects.push(item);
      else prefixes.push(key);
    }
    return { objects, prefixes, next };
  }

  async #all(): Promise<ObjectInfo[]> {
    let stamp: number;
    try {
      stamp = (await stat(this.dir)).mtimeMs;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    if (!this.#scan || this.#scan.stamp !== stamp) {
      const headers = new Map<string, LocalHeader & { size: number }>();
      for (const name of await readdir(this.dir)) {
        if (!/^[0-9a-f]{64}$/.test(name)) continue;
        const header = await readLocalHeader(path.join(this.dir, name));
        if (header) headers.set(name, header);
      }
      this.#scan = { stamp, headers };
    }
    return [...this.#scan.headers.values()].map((header) => ({ key: header.key, size: header.size, etag: header.etag, mtime: new Date(header.mtime) }));
  }
}

function localMeta(header: LocalHeader, size: number): ObjectMeta {
  return { key: header.key, size, etag: header.etag, mtime: new Date(header.mtime), contentType: header.contentType, metadata: { ...header.metadata } };
}

/** The first line of an object file and the size of what follows it. Null when the file went away meanwhile. */
async function readLocalHeader(file: string): Promise<(LocalHeader & { size: number }) | null> {
  let handle;
  try {
    handle = await open(file, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const total = (await handle.stat()).size;
    let buffer = Buffer.alloc(0);
    for (let size = 4096; ; size *= 4) {
      buffer = Buffer.alloc(Math.min(size, total));
      await handle.read(buffer, 0, buffer.length, 0);
      const split = buffer.indexOf(0x0a);
      if (split !== -1) return { ...(JSON.parse(buffer.subarray(0, split).toString("utf8")) as LocalHeader), size: total - split - 1 };
      if (buffer.length >= total) return null;
    }
  } finally {
    await handle.close();
  }
}

function statusOf(error: unknown): { name?: string; status?: number } {
  if (!error || typeof error !== "object") return {};
  const row = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return { name: row.name, status: row.$metadata?.httpStatusCode };
}

function isMissing(error: unknown): boolean {
  const { name, status } = statusOf(error);
  return name === "NoSuchKey" || name === "NotFound" || (status === 404 && name !== "NoSuchBucket");
}

/** 412 when the condition is false. 409 when another conditional write to the same key was in flight. */
function isPreconditionFailed(error: unknown): boolean {
  const { name, status } = statusOf(error);
  return name === "PreconditionFailed" || name === "ConditionalRequestConflict" || status === 412 || status === 409;
}
