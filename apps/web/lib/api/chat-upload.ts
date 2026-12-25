import { createHash } from "node:crypto";
import { posix } from "node:path";
import { db, fileScopePrefix, MAX_FILE_KEY_BYTES, MAX_FILE_SEGMENT_LENGTH, ObjectFileSystem, ObjectTooLargeError, readFileLimits, sniffContentType } from "@waka/db";

import { CHAT_UPLOAD_MAX_BYTES, CHAT_UPLOAD_MAX_FILES, CHAT_UPLOAD_MAX_PARTS, CHAT_UPLOAD_PART_BYTES, type ChatUpload } from "../chat-upload-limits";
import { workspaceBlobStore } from "./blob-runtime";

const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[a-f0-9]{24}$/;
const LEGACY_CHAT_UPLOAD_PARTS_DIR = "chat-upload-parts/";
/** At most one open multi-part upload per attachment allowed in a single web chat message. */
const CHAT_UPLOAD_MAX_OPEN_UPLOADS = CHAT_UPLOAD_MAX_FILES;
/** Incomplete multi-part uploads older than 30 minutes are swept automatically. */
const CHAT_UPLOAD_PART_TTL_MS = 30 * 60 * 1000;
/** Parts read at once when the last one assembles the file. */
const CHAT_UPLOAD_PART_READS = 4;
const TOO_LARGE = `The file is larger than ${CHAT_UPLOAD_MAX_BYTES / 1024 / 1024} MB.`;
const LOCK_WAIT_BUDGET_MS = 12_000;
const LOCK_BACKOFF_BASE_MS = [25, 50, 75, 100, 125, 150, 200] as const;
const LOCK_JITTER_MS = 40;

let lockRetryDelaysForTests: readonly number[] | null = null;

/** Override advisory-lock backoff delays in unit tests so contention tests run quickly. */
export function setChatUploadLockBackoffForTests(delays?: readonly number[]) {
  lockRetryDelaysForTests = delays ?? null;
}

/** The workspace inbox path an attachment is kept at: the layout WhatsApp attachments are saved with. */
function inboxPath(hash: string, filename: string) {
  return `/workspace/inbox/${hash}/${filename}`;
}

/**
 * Raw object prefix holding in-flight web chat upload parts for a member.
 * Intentionally outside `{orgId}/member/{userId}/` and `{orgId}/team/` so sandbox STS mounts cannot read or tamper with parts.
 */
export function memberUploadPartsPrefix(orgId: string, userId: string) {
  return `${orgId}/uploads/${userId}/`;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function filenamePrefix(name: string, units: number, bytes: number) {
  let prefix = "";
  for (const { segment } of graphemes.segment(name)) {
    const size = Buffer.byteLength(segment);
    if (segment.length > units || size > bytes) break;
    prefix += segment;
    units -= segment.length;
    bytes -= size;
  }
  return prefix;
}

/** A path segment that preserves whole characters and leaves space for the final extension. */
export function cleanUploadName(name: string, maxBytes = MAX_FILE_KEY_BYTES) {
  if (maxBytes < 1) throw new ChatUploadError("invalid_input", "The upload path is too long.");
  const base = posix.basename(name.replaceAll("\\", "/")).toWellFormed().normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, "_");
  const safe = !base || base === "." || base === ".." ? "file" : base;
  if (safe.length <= MAX_FILE_SEGMENT_LENGTH && Buffer.byteLength(safe) <= maxBytes) return safe;
  const ext = posix.extname(safe);
  let stem = safe.slice(0, safe.length - ext.length);
  // Keep at least the first character of the stem, even when the extension alone exceeds the limit.
  let first = graphemes.segment(stem)[Symbol.iterator]().next().value?.segment ?? "";
  if (first.length > MAX_FILE_SEGMENT_LENGTH || Buffer.byteLength(first) > maxBytes) {
    stem = "file";
    first = "f";
  }
  const suffix = filenamePrefix(ext, MAX_FILE_SEGMENT_LENGTH - first.length, maxBytes - Buffer.byteLength(first));
  const prefix = filenamePrefix(stem, MAX_FILE_SEGMENT_LENGTH - suffix.length, maxBytes - Buffer.byteLength(suffix));
  const result = prefix + suffix;
  if (result && result !== "." && result !== "..") return result;
  return "file".slice(0, maxBytes);
}

/** The page's link to a file the member attached: `/api/orgs/<org>/uploads/<hash>/<filename>`. */
export function chatUploadUrl(orgId: string, hash: string, filename: string) {
  return `/api/orgs/${encodeURIComponent(orgId)}/uploads/${hash}/${encodeURIComponent(filename)}`;
}

/** The org, hash and filename of a link chatUploadUrl made, or null for anything else. */
export function parseChatUploadUrl(url: string): { orgId: string; hash: string; filename: string } | null {
  // Only the site-relative link chatUploadUrl makes: no origin, query or fragment.
  const match = /^\/api\/orgs\/([^/?#]+)\/uploads\/([a-f0-9]{24})\/([^/?#]+)$/.exec(url);
  if (!match) return null;
  try {
    const orgId = decodeURIComponent(match[1]!), filename = decodeURIComponent(match[3]!);
    return filename === cleanUploadName(filename) ? { orgId, hash: match[2]!, filename } : null;
  } catch {
    return null;
  }
}

function memberFiles(orgId: string, userId: string, maxBytes: number) {
  // An attachment may be larger than the workspace's own file limit; the scope and team storage quotas still apply.
  return new ObjectFileSystem({
    blobs: workspaceBlobStore(),
    scope: { kind: "user", organizationId: orgId, userId },
    limits: { ...readFileLimits(), maxBytes },
  });
}

/** Parts of an upload in progress, under `{orgId}/uploads/{userId}/` outside every sandbox mount prefix. */
function partKey(orgId: string, userId: string, uploadId: string, part: number) {
  return `${memberUploadPartsPrefix(orgId, userId)}${uploadId}/${part}`;
}

export class ChatUploadError extends Error {
  constructor(
    readonly code: "invalid_input" | "too_large" | "missing_parts" | "quota_exceeded" | "too_many_uploads" | "upload_busy" | "conflict",
    message: string,
  ) {
    super(message);
  }
}

/**
 * Sweep expired upload parts (both new `{orgId}/uploads/{userId}/` and pre-deploy legacy `chat-upload-parts/`)
 * and verify open-upload count, member scope quota/paths (including staging parts), and team quota.
 */
async function guardAndSweepUploadQuota(input: {
  orgId: string;
  userId: string;
  uploadId?: string;
  targetKey: string;
  incomingBytes: number;
  nowMs: number;
}): Promise<void> {
  const { orgId, userId, uploadId, targetKey, incomingBytes, nowMs } = input;
  const objects = workspaceBlobStore().objects();
  const limits = readFileLimits();
  const scopePrefix = fileScopePrefix({ kind: "user", organizationId: orgId, userId });
  const legacyPartsPrefix = scopePrefix + LEGACY_CHAT_UPLOAD_PARTS_DIR;
  const partsPrefix = memberUploadPartsPrefix(orgId, userId);

  // Recursive mkdir adds one marker per missing parent. Any descendant implies a directory.
  const missingParents = new Set<string>();
  if (targetKey.startsWith(scopePrefix)) {
    for (let i = targetKey.indexOf("/", scopePrefix.length); i >= 0; i = targetKey.indexOf("/", i + 1)) {
      missingParents.add(targetKey.slice(0, i + 1));
    }
  }
  let scopeBytes = 0;
  let scopePaths = 0;
  let existingTargetSize: number | null = null;
  const activeUploadIds = new Set<string>();
  const expiredKeys: string[] = [];

  for await (const item of objects.list(scopePrefix)) {
    if (item.key.startsWith(legacyPartsPrefix)) {
      if (nowMs - item.mtime.getTime() > CHAT_UPLOAD_PART_TTL_MS) {
        expiredKeys.push(item.key);
        continue;
      }
    }
    for (const dir of missingParents) if (item.key.startsWith(dir)) missingParents.delete(dir);
    scopeBytes += item.size;
    scopePaths += 1;
    if (item.key === targetKey) {
      existingTargetSize = item.size;
    }
  }

  for await (const item of objects.list(partsPrefix)) {
    const ageMs = nowMs - item.mtime.getTime();
    if (ageMs > CHAT_UPLOAD_PART_TTL_MS) {
      expiredKeys.push(item.key);
      continue;
    }
    const rest = item.key.slice(partsPrefix.length);
    const id = rest.split("/", 1)[0];
    if (id) activeUploadIds.add(id);
    scopeBytes += item.size;
    scopePaths += 1;
    if (item.key === targetKey) {
      existingTargetSize = item.size;
    }
  }

  if (expiredKeys.length > 0) {
    await objects.deleteMany(expiredKeys);
  }

  if (uploadId && !activeUploadIds.has(uploadId) && activeUploadIds.size >= CHAT_UPLOAD_MAX_OPEN_UPLOADS) {
    throw new ChatUploadError(
      "too_many_uploads",
      "Too many uploads are in progress. Finish or wait a moment before uploading another file.",
    );
  }

  const deltaBytes = existingTargetSize === null ? incomingBytes : Math.max(0, incomingBytes - existingTargetSize);
  const addPaths = missingParents.size + (existingTargetSize === null ? 1 : 0);

  if ((addPaths > 0 && scopePaths + addPaths > limits.maxPaths) || (deltaBytes > 0 && scopeBytes + deltaBytes > limits.quotaScope)) {
    throw new ChatUploadError("quota_exceeded", "Your files are using all of the storage available. Delete some files and try again.");
  }

  if (deltaBytes > 0) {
    let orgBytes = 0;
    for await (const item of objects.list(`${orgId}/`)) {
      orgBytes += item.size;
    }
    if (orgBytes + deltaBytes > limits.quotaOrg) {
      throw new ChatUploadError("quota_exceeded", "Your files are using all of the storage available. Delete some files and try again.");
    }
  }
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

/**
 * Serialize upload quota/open-upload checks and writes per organization using a non-blocking
 * `pg_try_advisory_lock` with bounded backoff so waiting requests never pin DB pool connections.
 */
async function withChatUploadLock<T>(orgId: string, work: () => Promise<T>): Promise<T> {
  const lockKey = `waka:chat-upload-parts:${orgId}`;
  const testDelays = lockRetryDelaysForTests;
  const deadlineMs = Date.now() + LOCK_WAIT_BUDGET_MS;
  for (let attempt = 0; ; attempt++) {
    const client = await db.$client.connect();
    let acquired = false;
    let releaseError: unknown;
    try {
      const res = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked", [lockKey]);
      acquired = res.rows[0]?.locked === true;
      if (acquired) {
        return await work();
      }
    } finally {
      if (acquired) {
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [lockKey]).catch((err) => {
          releaseError = err;
        });
      }
      client.release(releaseError instanceof Error ? releaseError : undefined);
    }
    if (testDelays !== null) {
      if (attempt >= testDelays.length) break;
      await sleep(testDelays[attempt]!);
      continue;
    }
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) break;
    const baseMs = LOCK_BACKOFF_BASE_MS[Math.min(attempt, LOCK_BACKOFF_BASE_MS.length - 1)]!;
    const jitterMs = Math.floor(Math.random() * (LOCK_JITTER_MS + 1));
    await sleep(Math.min(remainingMs, baseMs + jitterMs));
  }
  throw new ChatUploadError("upload_busy", "Another upload is in progress. Please try again.");
}

/** Only staging keys are cancellable. A final part that already committed stays in the inbox. */
export async function cancelChatUpload(orgId: string, userId: string, uploadId: string) {
  if (!UPLOAD_ID.test(uploadId)) throw new ChatUploadError("invalid_input", "Invalid upload ID.");
  const keys = Array.from({ length: CHAT_UPLOAD_MAX_PARTS - 1 }, (_, part) => partKey(orgId, userId, uploadId, part));
  await withChatUploadLock(orgId, () => workspaceBlobStore().objects().deleteMany(keys));
}

/**
 * Store one part of a file. Parts arrive in order; the last one assembles the file into the member's workspace inbox
 * and returns it. Content addresses the inbox path, so the same file attached twice is kept once.
 */
export async function receiveChatUploadPart(input: {
  orgId: string; userId: string; uploadId: string; part: number; parts: number; name: string; type?: string; bytes: Uint8Array; nowMs?: number;
}): Promise<ChatUpload | null> {
  const { orgId, userId, uploadId, part, parts, bytes } = input;
  if (!UPLOAD_ID.test(uploadId) || !Number.isInteger(parts) || parts < 1 || parts > CHAT_UPLOAD_MAX_PARTS ||
      !Number.isInteger(part) || part < 0 || part >= parts) {
    throw new ChatUploadError("invalid_input", "The upload part is not valid.");
  }
  if (bytes.byteLength > CHAT_UPLOAD_PART_BYTES || (part < parts - 1 && bytes.byteLength !== CHAT_UPLOAD_PART_BYTES)) {
    throw new ChatUploadError("invalid_input", "The upload part has the wrong size.");
  }
  const nowMs = input.nowMs ?? Date.now();
  const objects = workspaceBlobStore().objects();
  if (part < parts - 1) {
    const key = partKey(orgId, userId, uploadId, part);
    await withChatUploadLock(orgId, async () => {
      await guardAndSweepUploadQuota({
        orgId,
        userId,
        uploadId,
        targetKey: key,
        incomingBytes: bytes.byteLength,
        nowMs,
      });
      await objects.put(key, bytes);
    });
    return null;
  }
  return withChatUploadLock(orgId, async () => {
    const earlier = Array.from({ length: parts - 1 }, (_, index) => partKey(orgId, userId, uploadId, index));
    const size = earlier.length * CHAT_UPLOAD_PART_BYTES + bytes.byteLength;
    let data: Buffer;
    try {
      if (size > CHAT_UPLOAD_MAX_BYTES) throw new ChatUploadError("too_large", TOO_LARGE);
      // Each part is copied to its place as it arrives, so the file is held in memory once.
      data = Buffer.allocUnsafe(size);
      for (let start = 0; start < earlier.length; start += CHAT_UPLOAD_PART_READS) {
        await Promise.all(earlier.slice(start, start + CHAT_UPLOAD_PART_READS).map(async (key, index) => {
          const found = await objects.get(key, undefined, undefined, CHAT_UPLOAD_PART_BYTES).catch((error: unknown) => {
            throw error instanceof ObjectTooLargeError ? new ChatUploadError("too_large", TOO_LARGE) : error;
          });
          if (!found) throw new ChatUploadError("missing_parts", "Some parts of the upload are missing. Attach the file again.");
          if (found.bytes.byteLength !== CHAT_UPLOAD_PART_BYTES) {
            throw new ChatUploadError("invalid_input", "The upload part has the wrong size.");
          }
          data.set(found.bytes, (start + index) * CHAT_UPLOAD_PART_BYTES);
        }));
      }
      data.set(bytes, size - bytes.byteLength);
    } finally {
      if (earlier.length > 0) {
        await objects.deleteMany(earlier);
      }
    }
    const hash = createHash("sha256").update(data).digest("hex").slice(0, 24);
    const folder = fileScopePrefix({ kind: "user", organizationId: orgId, userId }) + inboxPath(hash, "").slice(1);
    // ObjectFileSystem also checks for a directory marker (key + "/") before creating the file.
    const filename = cleanUploadName(input.name, MAX_FILE_KEY_BYTES - Buffer.byteLength(folder) - 1);
    const url = chatUploadUrl(orgId, hash, filename);
    const path = inboxPath(hash, filename);
    const targetKey = folder + filename;
    // Earlier staging parts were already removed above, so quota checks count the final file once without double counting.
    await guardAndSweepUploadQuota({
      orgId,
      userId,
      targetKey,
      incomingBytes: data.byteLength,
      nowMs,
    });
    const mediaType = uploadMediaType(data, input.type);
    const fs = memberFiles(orgId, userId, CHAT_UPLOAD_MAX_BYTES);
    try {
      await fs.mkdir(posix.dirname(path), { recursive: true });
      const result = await fs.putBytes(path, data, { expected: { id: null, sha256: null }, contentType: mediaType });
      if (result.status === "stale") {
        const saved = await readChatUpload(orgId, userId, hash, filename);
        if (!saved || !data.equals(saved.bytes)) {
          throw new ChatUploadError("conflict", "The saved file changed. Rename your file and attach it again.");
        }
      }
    } catch (error) {
      if (error instanceof Error && error.message === "file_too_large") throw new ChatUploadError("too_large", TOO_LARGE);
      if (error instanceof Error && (error.message === "path_limit_exceeded" || /quota_exceeded$/.test(error.message))) {
        throw new ChatUploadError("quota_exceeded", "Your files are using all of the storage available. Delete some files and try again.");
      }
      throw error;
    }
    return { url, filename, mediaType, size: data.byteLength };
  });
}

/**
 * The content type kept for an attached file. Images and PDFs are recognised from their bytes (Eve checks those
 * again); for other files the browser's declared type (a Word document, CSV, audio) says more than sniffing can.
 */
export function uploadMediaType(bytes: Uint8Array, declared?: string) {
  const sniffed = sniffContentType(bytes);
  if (sniffed.startsWith("image/") || sniffed === "application/pdf") return sniffed;
  const type = declared?.split(";")[0]?.trim().toLowerCase();
  if (type && /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(type) && !type.startsWith("image/") && type !== "application/pdf") {
    return type;
  }
  return sniffed;
}

/** Where an attached file is stored, or null for a hash or filename no upload has. */
export function chatUploadKey(orgId: string, userId: string, hash: string, filename: string) {
  if (!HASH.test(hash) || filename !== cleanUploadName(filename)) return null;
  return fileScopePrefix({ kind: "user", organizationId: orgId, userId }) + inboxPath(hash, filename).slice(1);
}

/** The saved copy of an attached file without its bytes, or null. Does not tell whether it was edited since. */
export async function headChatUpload(orgId: string, userId: string, hash: string, filename: string) {
  const key = chatUploadKey(orgId, userId, hash, filename);
  const meta = key && await workspaceBlobStore().objects().head(key);
  return meta ? { path: inboxPath(hash, filename), size: meta.size, mediaType: meta.contentType } : null;
}

/**
 * A file the member attached, read back from their own workspace inbox, or null when it is gone, was replaced or is
 * larger than `maxBytes`.
 */
export async function readChatUpload(orgId: string, userId: string, hash: string, filename: string, maxBytes = CHAT_UPLOAD_MAX_BYTES) {
  if (!HASH.test(hash) || filename !== cleanUploadName(filename)) return null;
  const path = inboxPath(hash, filename);
  try {
    const file = await memberFiles(orgId, userId, maxBytes).readFileDigest(path);
    if (!file.sha256.startsWith(hash)) return null;
    return { bytes: file.bytes, mediaType: file.contentType || sniffContentType(file.bytes), path };
  } catch (error) {
    if (error instanceof Error && /^(ENOENT|ENOTDIR|EISDIR|ELOOP|file_too_large)/.test(error.message)) return null;
    throw error;
  }
}
