import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { readConnectorOAuthApps } from "../connector-oauth-apps";
import { emailSenderFromEnv, type EmailSender } from "../email";
import { renderEmailHtml } from "../email-layout";
import { readImportBytes, SkillImportTooLarge } from "./skill-import-body";

const BODY_LIMIT = 64 * 1024;

/** Services that send signed data protection requests to the app's owner, and the header with the HMAC-SHA256 (hex) of the raw body. */
const SIGNATURE_HEADERS: ReadonlyMap<string, string> = new Map([["nuvemshop", "x-linkedstore-hmac-sha256"]]);

const REQUESTS = {
  "store-redact": { title: "Delete a store's data", paragraph: "A store removed the app. Delete the data held for this store." },
  "customer-redact": { title: "Delete a customer's data", paragraph: "A customer of this store asked for deletion. Delete the data held about this customer." },
  "customer-data-request": { title: "Report a customer's data", paragraph: "A customer of this store asked which data is held about them. Send the answer to the store, not to the service." },
} as const;

const id = z.union([z.number().int(), z.string().regex(/^[\w-]{1,64}$/)]).transform(String);
const ids = z.array(id).nullish().transform((list) => list ?? []);
/** Only identifiers are read. The payload also has the customer's email, phone and tax ID, which stay out of the email. */
const payloadSchema = z.object({
  store_id: id,
  customer: z.object({ id: id.nullish() }).nullish(),
  orders_to_redact: ids,
  orders_requested: ids,
  checkouts_requested: ids,
  drafts_orders_requested: ids,
  data_request: z.object({ id }).nullish(),
});

type Deps = { env?: Record<string, string | undefined>; sender?: EmailSender | null };

const answer = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

/**
 * A signed data protection request about an app from WAKA_CONNECTOR_OAUTH_APPS. It goes to WAKA_PRIVACY_CONTACT by email
 * and is confirmed only after the email service accepted it, so the service repeats a request that did not arrive.
 */
export async function connectorPrivacyResponse(request: Request, service: string, kind: string, deps: Deps = {}): Promise<Response> {
  const env = deps.env ?? process.env;
  const copy = Object.hasOwn(REQUESTS, kind) ? REQUESTS[kind as keyof typeof REQUESTS] : null;
  const header = SIGNATURE_HEADERS.get(service);
  const app = header && readConnectorOAuthApps(env).get(service);
  const contact = env.WAKA_PRIVACY_CONTACT?.trim();
  if (!copy || !header || !app || !contact) return answer(404);

  if (!request.body) return answer(401);
  let bytes;
  try { bytes = await readImportBytes(request.body, BODY_LIMIT); } catch (error) { return answer(error instanceof SkillImportTooLarge ? 413 : 400); }
  const signature = request.headers.get(header) ?? "";
  if (!/^[a-f0-9]{64}$/i.test(signature) ||
      !timingSafeEqual(Buffer.from(signature, "hex"), createHmac("sha256", app.clientSecret).update(bytes).digest())) return answer(401);

  let payload;
  try { payload = payloadSchema.parse(JSON.parse(Buffer.from(bytes).toString("utf8"))); } catch { return answer(400); }

  const reference = createHash("sha256").update(`${service}\n${kind}\n`).update(bytes).digest("hex");
  const lines = [
    ["Service", service],
    ["Store ID", payload.store_id],
    // A request without the ID still has to reach a person, who can ask the service about it.
    ["Customer ID", kind === "store-redact" ? undefined : payload.customer?.id ?? "not given"],
    ["Request ID", payload.data_request?.id],
    ["Orders", [...payload.orders_to_redact, ...payload.orders_requested].join(", ")],
    ["Checkouts", payload.checkouts_requested.join(", ")],
    ["Draft orders", payload.drafts_orders_requested.join(", ")],
    ["Reference", reference.slice(0, 12)],
  ].filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`).join("\n");
  const subject = `Privacy request from ${service}: ${copy.title.toLowerCase()}`;
  const sender = deps.sender === undefined ? await emailSenderFromEnv(env) : deps.sender;
  if (!sender) return answer(503);
  try {
    // The service repeats a request it got no answer to within a few seconds. The key keeps that to one email.
    await sender({ to: contact, subject, text: `${copy.paragraph}\n\n${lines}`, idempotencyKey: `connector-privacy-${reference}`,
      html: renderEmailHtml({ locale: "en", subject, title: [copy.title], paragraphs: [copy.paragraph], quote: { label: "Request", text: lines } }) });
  } catch {
    return answer(503);
  }
  return answer(200);
}
