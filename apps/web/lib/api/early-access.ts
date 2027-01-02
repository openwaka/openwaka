import { db, tables } from "@waka/db";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { checkBotId } from "botid/server";
import { checkRateLimit } from "@vercel/firewall";
import { APPLICATION_SOURCES, applicationRegion, applicationSchema } from "../early-access-form";
import { earlyAccessSince } from "../early-access-config";
import { BOT_CHECK_LEVEL } from "../auth/bot-protection";
import { getAuth } from "../auth/auth";
import { earlyAccessRetentionOver } from "../auth/early-access";
import { signInCodeEmailKey } from "../auth/sign-in-code-limit";
import { captureAggregateEvent } from "../analytics/product-server";

const table = tables.earlyAccessApplication;
type Application = typeof table.$inferInsert;
/** What not every source of applications asks for. */
const OPTIONAL_ANSWERS = { role: "", companySize: "", chatApps: [] as string[], tools: [] as string[], contactApp: null, contactHandle: null, website: null, region: null, targetMarkets: [] as string[] };
type Answers = Pick<Application, "email" | "company" | "companyKind" | "firstTask" | "locale" | "sourcePage"> & Partial<Pick<Application, keyof typeof OPTIONAL_ANSWERS>>;

/**
 * Stores the one application of an email. It changes a pending application or replaces one whose time is up, never
 * a decided one. A pending application keeps the answers this source did not ask for, and its region when the new one
 * is unknown; a replaced one loses them. Every change moves `createdAt` forward by at least the millisecond reviewers
 * can read, because their decision names the submission by it.
 */
export async function saveEarlyAccessApplication({ region, ...given }: Answers): Promise<void> {
  const now = new Date();
  const answers = region ? { ...given, region } : given;
  const values = { ...OPTIONAL_ANSWERS, ...answers, createdAt: now };
  const over = earlyAccessRetentionOver(now);
  const kept = Object.fromEntries((Object.keys(OPTIONAL_ANSWERS) as (keyof typeof OPTIONAL_ANSWERS)[]).filter(name => !(name in answers))
    .map(name => [name, sql`CASE WHEN ${over} THEN excluded.${sql.identifier(name)} ELSE ${table[name]} END`]));
  await db.insert(table).values(values).onConflictDoUpdate({
    target: table.email,
    // Clearing the old review keeps an expired approval and its link from carrying over to the new application.
    set: { ...answers, ...kept, createdAt: sql`greatest(excluded."createdAt", date_trunc('milliseconds', ${table.createdAt}) + interval '1 millisecond')`, status: "pending", reviewedAt: null, tokenHash: null, approvalEmailSentAt: null },
    setWhere: and(isNull(table.claimedAt), or(eq(table.status, "pending"), over)),
  });
}

/** How a choice is stored: "other" becomes the text typed for it. */
export const storedChoice = (value: string, other: string) => value === "other" ? `Other: ${other}` : value;
export const storedChoices = (values: string[], other: string) => [...new Set(values.map(value => storedChoice(value, other)))];

/** Analytics keeps only the listed source groups, never the raw value. */
export function applicationSourceGroup(sourcePage: string) {
  const group = sourcePage.split("-")[0];
  return APPLICATION_SOURCES.find(source => source === group) ?? "other";
}

export async function submitEarlyAccessApplication(request: Request): Promise<Response> {
  if (!earlyAccessSince()) return new Response(null, { status: 404 });
  const verdict = await checkBotId({ advancedOptions: { checkLevel: BOT_CHECK_LEVEL }, developmentOptions: { bypass: "HUMAN" } });
  if (verdict.isBot) return Response.json({ error: "verification_failed" }, { status: 403 });
  const text = await request.text();
  if (text.length > 16_000) return Response.json({ error: "invalid_request" }, { status: 400 });
  let json: unknown;
  try { json = JSON.parse(text); } catch { return Response.json({ error: "invalid_request" }, { status: 400 }); }
  const parsed = applicationSchema.safeParse(json);
  if (!parsed.success) return Response.json({ error: "invalid_request", fields: parsed.error.issues.map(issue => issue.path[0]) }, { status: 400 });
  const value = parsed.data;
  if (process.env.VERCEL_ENV === "production") {
    const { secret } = await (await getAuth()).$context;
    const limit = await checkRateLimit("early-access-email", {
      request, rateLimitKey: signInCodeEmailKey(value.email, secret), timeout: 5000,
    });
    if (limit.error) throw new Error("Early access rate limit unavailable");
    if (limit.rateLimited) return Response.json({ error: "rate_limited" }, { status: 429 });
  }
  await saveEarlyAccessApplication({
    email: value.email, company: value.company,
    role: storedChoice(value.role, value.roleOther),
    companySize: value.companySize,
    companyKind: storedChoice(value.companyKind, value.companyKindOther),
    chatApps: storedChoices(value.chatApps, value.chatAppsOther),
    tools: storedChoices(value.tools, value.toolsOther),
    firstTask: value.firstTask, locale: value.locale, sourcePage: value.sourcePage,
    // A form opened before this question existed sends no answer at all, which clears nothing.
    ...(value.targetMarkets && { targetMarkets: value.targetMarkets }),
    region: applicationRegion.safeParse(request.headers.get("x-vercel-ip-country")).data,
  });
  // One signal per accepted submission, even when a final decision means the stored row stays unchanged.
  captureAggregateEvent("waka_early_access_applied", {
    role: value.role, size: value.companySize, kind: value.companyKind,
    source_page: applicationSourceGroup(value.sourcePage),
  });
  return Response.json({ accepted: true }, { headers: { "Cache-Control": "no-store" } });
}
