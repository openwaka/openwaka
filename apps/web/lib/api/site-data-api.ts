import { createHmac, timingSafeEqual } from "node:crypto";
import { databaseSecret, db, docDataSources, DOC_DATA_NAME } from "@waka/db";
import { z } from "zod";
import { loadSiteData, type DocDataAccess, type readDocDataSource } from "./doc-data";
import { docJson } from "./docs-api";

const MAX_SKEW_MS = 5 * 60 * 1000;
const bodySchema = z.object({
  role: z.enum(["team", "client"]),
  account: z.string().max(100).nullable().optional(),
  names: z.array(z.string().regex(DOC_DATA_NAME)).max(20).optional(),
}).strict();

export function siteDataSecret(docId: string, env: NodeJS.ProcessEnv = process.env) {
  const root = env.BETTER_AUTH_SECRET?.trim() || databaseSecret("site-data", env) || env.CHANNEL_SECRET_KEY?.trim();
  if (!root) return null;
  return createHmac("sha256", root).update("waka-site-data-v1:" + docId).digest("hex");
}

export function signSiteDataBody(secret: string, timestamp: string, rawBody: string) {
  return "sha256=" + createHmac("sha256", secret).update(timestamp + "." + rawBody).digest("hex");
}

function validSignature(secret: string, timestamp: string | null, signature: string | null, rawBody: string, now: number) {
  if (!timestamp || !signature || !/^\d{10,16}$/.test(timestamp)) return false;
  const ts = Number(timestamp);
  if (!Number.isSafeInteger(ts) || Math.abs(now - ts) > MAX_SKEW_MS) return false;
  const expected = Buffer.from(signSiteDataBody(secret, timestamp, rawBody));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function siteDataResponse(
  request: Request,
  docId: string,
  options?: {
    env?: NodeJS.ProcessEnv;
    now?: () => number;
    read?: (access: DocDataAccess, source: Parameters<typeof readDocDataSource>[1]) => ReturnType<typeof readDocDataSource>;
  },
) {
  const now = options?.now ?? Date.now;
  const rawBody = await request.text();
  const secret = siteDataSecret(docId, options?.env);
  if (!secret || !validSignature(secret, request.headers.get("x-waka-timestamp"), request.headers.get("x-waka-signature"), rawBody, now())) {
    return docJson({ error: "unauthorized" }, 401);
  }
  const parsed = bodySchema.safeParse((() => {
    try { return JSON.parse(rawBody); } catch { return null; }
  })());
  if (!parsed.success) return docJson({ error: "invalid_request" }, 400);

  const doc = await db.query.doc.findFirst({
    where: { id: docId },
    columns: { id: true, organizationId: true },
    with: { versions: { orderBy: { number: "desc" }, limit: 1, columns: { id: true, sourceFormat: true } } },
  });
  const latest = doc?.versions[0];
  if (!doc || !latest || latest.sourceFormat !== "app") return docJson({ error: "not_found" }, 404);

  const records = await docDataSources(latest.id);
  const result = await loadSiteData(
    doc.organizationId,
    records,
    { role: parsed.data.role, account: parsed.data.account ?? null },
    parsed.data.names,
    { refresh: true, now, ...(options?.read && { read: options.read }) },
  );
  return docJson(result);
}
