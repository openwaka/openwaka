import { createHmac, createPublicKey, verify } from "node:crypto";
import { db, siteDatabase, tables, transaction } from "@waka/db";
import { and, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import { signInCodeEmail } from "../auth/sign-in-code-email";
import { emailSenderFromEnv } from "../email";
import { siteAuthKeys, siteHosting, siteSettings } from "./site-hosting";

const event = z.object({
  event_id: z.uuid(), event_type: z.literal("send.otp"), timestamp: z.iso.datetime({ offset: true }),
  context: z.object({ endpoint_id: z.string().min(1) }),
  user: z.object({ email: z.email().max(254) }),
  event_data: z.object({
    otp_code: z.string().regex(/^\d{6}$/), otp_type: z.literal("sign-in"),
    delivery_preference: z.literal("email").optional(), expires_at: z.iso.datetime({ offset: true }),
  }),
});

function parse(value: string): unknown {
  try { return JSON.parse(value); } catch { return null; }
}

type SiteAuth = Awaited<ReturnType<ReturnType<typeof siteHosting>["neon"]["signIn"]>> & { keys: Awaited<ReturnType<typeof siteAuthKeys>> };
const siteAuths = new Map<string, { value: Promise<SiteAuth>; until: number; refresh: number; kids?: string[] }>();

// Anyone can call the receiver, and only these keys tell Neon's requests from the rest. Look them up
// once per Site for five minutes, so unsigned requests cannot use up the provider's API limit.
// An unknown key looks again after 30 seconds. A failed lookup is kept for three, within Neon's retries.
function siteAuth(settings: NonNullable<ReturnType<typeof siteSettings>>, docId: string, kid: string) {
  const now = Date.now();
  const cached = siteAuths.get(docId);
  if (cached && now < cached.until && (now < cached.refresh || cached.kids?.includes(kid))) return cached.value;
  const value = siteHosting(settings).neon.signIn(docId).then(async auth => ({ ...auth, keys: await siteAuthKeys(auth.baseUrl) }));
  const entry: NonNullable<typeof cached> = { value, until: Infinity, refresh: Infinity };
  if (siteAuths.size >= 1000) siteAuths.clear();
  siteAuths.set(docId, entry);
  value.then(({ keys }) => {
    Object.assign(entry, { kids: keys.map(k => k.kid), until: Date.now() + 300_000, refresh: Date.now() + 30_000 });
  }, () => { entry.until = Date.now() + 3000; });
  return value;
}

function signed(raw: Buffer, headers: Headers, keys: SiteAuth["keys"], timestamp: string) {
  const kid = headers.get("neon-better-auth-signature-kid");
  const parts = /^([\w-]+)\.\.([\w-]+)$/.exec(headers.get("neon-better-auth-signature") ?? "");
  if (!kid || !parts) return false;
  const header = z.object({ alg: z.literal("EdDSA"), kid: z.literal(kid) })
    .safeParse(parse(Buffer.from(parts[1], "base64url").toString()));
  if (!header.success) return false;
  // Neon signs a detached JWS whose payload is timestamp + "." + base64url(raw bytes).
  const key = keys.find(k => k.kid === kid && k.kty === "OKP" && k.crv === "Ed25519");
  if (!key?.x) return false;
  const payload = Buffer.from(timestamp + "." + raw.toString("base64url")).toString("base64url");
  return verify(null, Buffer.from(parts[1] + "." + payload), createPublicKey({ key, format: "jwk" }), Buffer.from(parts[2], "base64url"));
}

// Serialize only deliveries from one Site to the same inbox. Keep successful event IDs for the rolling hour,
// and use the same provider key if the response or the database commit is lost.
async function deliver(bucket: string, eventId: string, send: () => Promise<void>) {
  const cache = tables.chatStateCache;
  const keyPrefix = "site-otp:" + bucket;
  return transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${keyPrefix}, 0))`);
    const recent = await tx.select({ id: cache.cacheKey }).from(cache)
      .where(and(eq(cache.keyPrefix, keyPrefix), gt(cache.expiresAt, sql`now()`)));
    if (recent.some(row => row.id === eventId)) return 200;
    if (recent.length >= 5) return 429;
    await send();
    await tx.insert(cache).values({ keyPrefix, cacheKey: eventId, value: "sent", expiresAt: sql`now() + interval '1 hour'` });
    return 200;
  }, { timeout: 12_000 });
}

export async function siteOtpResponse(request: Request, docId: string) {
  const reply = (status: number) => new Response(null, { status });
  const timestamp = request.headers.get("neon-better-auth-timestamp");
  if (!z.uuid().safeParse(docId).success || !timestamp || !/^\d{13}$/.test(timestamp) ||
      Math.abs(Date.now() - Number(timestamp)) > 300_000) return reply(401);
  const kid = request.headers.get("neon-better-auth-signature-kid");
  if (!request.headers.has("neon-better-auth-signature") || !kid) return reply(401);
  if (Number(request.headers.get("content-length")) > 16384) return reply(413);
  const raw = Buffer.from(await request.arrayBuffer());
  if (raw.length > 16384) return reply(413);
  const parsed = event.safeParse(parse(raw.toString()));
  if (!parsed.success || parsed.data.event_id !== request.headers.get("neon-better-auth-event-id") ||
      parsed.data.event_type !== request.headers.get("neon-better-auth-event-type")) return reply(400);
  const { event_id, context, user, event_data, timestamp: issued } = parsed.data;
  const expires = Date.parse(event_data.expires_at);
  if (expires <= Date.now() || expires <= Date.parse(issued)) return reply(401);

  let stage = "lookup";
  try {
    const settings = siteSettings();
    if (!settings) throw new Error();
    const doc = await db.query.doc.findFirst({
      where: { id: docId, versions: { sourceFormat: "app" } }, columns: { title: true },
    });
    if (!doc) return reply(404);
    const auth = await siteAuth(settings, docId, kid);
    stage = "signature";
    if (new URL(auth.baseUrl).hostname.split(".")[0] !== context.endpoint_id ||
        !signed(raw, request.headers, auth.keys, timestamp)) return reply(401);

    stage = "membership";
    const email = user.email.toLowerCase();
    if (!await siteDatabase(await auth.connection()).isMember(email)) return reply(403);
    stage = "send";
    const bucket = createHmac("sha256", settings.key).update("site-otp:" + docId + ":" + email).digest("hex");
    const status = await deliver(bucket, docId + ":" + event_id, async () => {
      const send = await emailSenderFromEnv();
      if (!send) throw new Error();
      const message = signInCodeEmail({
        email, code: event_data.otp_code, minutes: Math.ceil((expires - Date.parse(issued)) / 60_000),
        siteTitle: doc.title, locale: "en",
      });
      await send({ ...message, idempotencyKey: `site-otp/${docId}/${event_id}` });
    });
    if (status === 429) console.warn("Site sign-in email rate limited", { docId });
    return reply(status);
  } catch {
    // Neon retries 5xx. Provider errors and the request can contain the code or recipient.
    console.error("Site sign-in email failed", { docId, stage });
    return reply(503);
  }
}
