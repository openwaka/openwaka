import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { databaseSecret, db, readFileLimits, type ObjectStore } from "@waka/db";
import { z } from "zod";
import { MAX_FILE_BYTES, PART_BYTES, unsupportedFile } from "../../../../site-starter/lib/file-limits";
import { fileSignature, readPart } from "../../../../site-starter/lib/file-wire";
import { captureProductEvent } from "../analytics/product-server";
import { workspaceBlobStore } from "./blob-runtime";
import { CHAT_UPLOAD_PART_TTL_MS, cleanUploadName, uploadMediaType, withUploadLock } from "./chat-upload";

const uploadSchema = z.object({
  id: z.uuid(), name: z.string().min(1).max(512), type: z.string().max(128),
  size: z.number().int().positive(), part: z.number().int().nonnegative(),
}).strict();
const identity = z.object({ email: z.string().min(1).max(320), role: z.enum(["team", "client"]), account: z.string().min(1).max(100).nullable() });
const fileId = z.string().regex(/^[a-f0-9]{64}$/);
const requestSchema = z.union([
  identity.extend({ upload: uploadSchema }).strict(),
  identity.extend({ download: fileId }).strict(),
  identity.extend({ role: z.literal("team"), remove: fileId }).strict(),
]).refine(value => (value.role === "team") === (value.account === null));
type Upload = z.infer<typeof identity> & { upload: z.infer<typeof uploadSchema> };
const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const error = (error: string, status: number) => Response.json({ error }, { status, headers });
const missing = () => error("not_found", 404);
const encode = (text: string) => Buffer.from(text).toString("base64url");

export function siteFileSecret(docId: string, env: NodeJS.ProcessEnv = process.env) {
  const root = env.BETTER_AUTH_SECRET?.trim() || databaseSecret("site-files", env) || env.CHANNEL_SECRET_KEY?.trim();
  return root ? createHmac("sha256", root).update("waka-site-files-v1:" + docId).digest("hex") : null;
}

async function download(objects: ObjectStore, key: string, account: string | null, signal: AbortSignal) {
  const meta = await objects.head(key);
  if (!meta?.metadata.filename || !meta.metadata.scope || (account !== null && meta.metadata.scope !== encode(account))) return missing();
  const file = await objects.openStream(key, signal, { ifMatch: meta.etag });
  if (!file) return missing();
  const name = Buffer.from(meta.metadata.filename, "base64url").toString();
  return new Response(file.body, { headers: {
    ...headers,
    "content-type": "application/octet-stream",
    "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(name).replaceAll("'", "%27"),
  } });
}

/** One Site, and so one outside client, cannot fill the storage the whole team shares. */
const siteQuota = () => readFileLimits().quotaOrg / 5;

async function receive(objects: ObjectStore, orgId: string, base: string, input: Upload, bytes: Buffer,
  locked: <T>(work: () => Promise<T>) => Promise<T | null>,
) {
  const { part, ...file } = input.upload;
  if (file.size > MAX_FILE_BYTES) return { error: "too_large", status: 413 };
  const offset = part * PART_BYTES;
  if (offset >= file.size || bytes.length !== Math.min(PART_BYTES, file.size - offset)) return { error: "invalid", status: 400 };
  const name = cleanUploadName(file.name, 240).replace(/[\u202a-\u202e\u2066-\u2069]/g, "_");
  if (unsupportedFile(name)) return { error: "unsupported", status: 415 };

  // Bind every part to the same person, scope and declaration, even when clients reuse a browser UUID.
  const owner = createHash("sha256").update(input.email).digest("hex");
  const id = createHash("sha256").update(JSON.stringify([owner, input.account, file])).digest("hex");
  const target = base + "site-files/" + id;
  const staging = base + "site-parts/" + owner + "/";
  const prefix = staging + id + "/";
  const earlier = Array.from({ length: part }, (_, i) => prefix + i);
  const final = offset + bytes.length === file.size;
  // Read the earlier parts before taking the lock that chat uploads share. They are absent when a stored file is sent again.
  const found = final ? await Promise.all(earlier.map(key => objects.get(key, undefined, undefined, PART_BYTES))) : [];

  return locked(async () => {
    const active = new Set<string>();
    const parts = new Set<string>();
    let total = 0, siteTotal = 0;
    for await (const item of objects.list(orgId + "/")) {
      // The answer to the last part was lost and the browser sent it again.
      if (item.key === target) return { id, name, size: file.size };
      // A dropped connection leaves parts until the daily sweep. They must not block the person for that long.
      if (item.key.startsWith(staging) && Date.now() - item.mtime.getTime() < CHAT_UPLOAD_PART_TTL_MS) active.add(item.key.slice(staging.length).split("/")[0]!);
      if (item.key.startsWith(prefix)) parts.add(item.key);
      total += item.size;
      if (item.key.startsWith(base + "site-")) siteTotal += item.size;
    }
    // Only the part being sent may already be there, from a request whose answer was lost.
    parts.delete(prefix + part);
    if (parts.size !== part || earlier.some(key => !parts.has(key))) return { error: "invalid", status: 409 };
    if (total + bytes.length > readFileLimits().quotaOrg || siteTotal + bytes.length > siteQuota()) return { error: "quota", status: 413 };
    if (!final) {
      if (!active.has(id) && active.size >= 10 && !part) return { error: "unavailable", status: 429 };
      await objects.put(prefix + part, bytes);
      return { pending: true };
    }

    const data = Buffer.alloc(file.size);
    for (const [i, item] of found.entries()) {
      if (item?.bytes.length !== PART_BYTES) return { error: "invalid", status: 409 };
      data.set(item.bytes, i * PART_BYTES);
    }
    data.set(bytes, offset);
    // The ownership check and the bytes become visible in a single write. Size and time are native object fields.
    const saved = await objects.put(target, data, {
      ifAbsent: true, contentType: uploadMediaType(data, file.type),
      metadata: { filename: encode(name), scope: input.account === null ? "-" : encode(input.account), uploader: encode(input.email) },
    });
    if (saved.status !== "written") return { error: "invalid", status: 409 };
    // An interrupted cleanup is retried by the Doc artifact sweep.
    if (earlier.length) await objects.deleteMany(earlier).catch(() => {});
    return { id, name, size: file.size };
  });
}

export async function siteFileResponse(request: Request, docId: string, store?: ObjectStore) {
  const secret = siteFileSecret(docId);
  const timestamp = request.headers.get("x-waka-timestamp") ?? "";
  const metadata = request.headers.get("x-waka-file") ?? "";
  const signature = request.headers.get("x-waka-signature") ?? "";
  if (!secret || !/^\d{13}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > 300_000 ||
      !/^[a-f0-9]{64}$/.test(signature) || metadata.length > 6000) return error("unauthorized", 401);
  const bytes = await readPart(request);
  if (!bytes) return error("too_large", 413);
  if (!timingSafeEqual(Buffer.from(fileSignature(secret, timestamp, metadata, bytes)), Buffer.from(signature))) return error("unauthorized", 401);
  let raw;
  try { raw = JSON.parse(Buffer.from(metadata, "base64url").toString()); } catch { return error("invalid", 400); }
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success) return missing();
  const input = parsed.data;

  // The first version lives as long as the Site. Republishing and restoring never move its files.
  const doc = await db.query.doc.findFirst({
    where: { id: docId }, columns: { organizationId: true },
    with: { versions: { where: { number: 1 }, columns: { id: true, sourceFormat: true } } },
  });
  const first = doc?.versions[0];
  if (!doc || first?.sourceFormat !== "app") return missing();
  const orgId = doc.organizationId;
  const base = `${orgId}/docs/${docId}/${first.id}/`;
  const objects = store ?? workspaceBlobStore().objects();
  if ("download" in input) return download(objects, base + "site-files/" + input.download, input.account, request.signal);

  if ("remove" in input) {
    await objects.delete(base + "site-files/" + input.remove);
    return Response.json({ removed: true }, { headers });
  }

  // Publishing holds the Site's own lock for minutes, so uploads do not take it. The daily sweep
  // removes a file stored just as its Site was deleted.
  const result = await receive(objects, orgId, base, input, bytes, work => withUploadLock(orgId, async () => {
    if (!await db.query.doc.findFirst({ where: { id: docId, organizationId: orgId }, columns: { id: true } })) return null;
    return work();
  }, [`waka:delete-org:${orgId}`])).catch(() => ({ error: "unavailable", status: 503 }));
  if (!result) return missing();
  if (!("pending" in result)) captureProductEvent("waka_site_upload_finished", {
    orgId, key: JSON.stringify([docId, input.email, input.upload.id]),
  }, { outcome: result.error ?? "stored" });
  return Response.json(result.error ? { error: result.error } : result, { status: result.status ?? 200, headers });
}
