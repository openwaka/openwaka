import { db, tables } from "@waka/db";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { checkBotId } from "botid/server";
import { checkRateLimit } from "@vercel/firewall";
import { APPLICATION_SOURCES, applicationSchema } from "../early-access-form";
import { earlyAccessSince } from "../early-access-config";
import { BOT_CHECK_LEVEL } from "../auth/bot-protection";
import { getAuth } from "../auth/auth";
import { earlyAccessRetentionOver } from "../auth/early-access";
import { signInCodeEmailKey } from "../auth/sign-in-code-limit";
import { captureAggregateEvent } from "../analytics/product-server";

const table = tables.earlyAccessApplication;
type Application = typeof table.$inferInsert;
/** What not every source of applications asks for. */
const OPTIONAL_ANSWERS = { role: "", companySize: "", chatApps: [] as string[], tools: [] as string[], contactApp: null, contactHandle: null, website: null };
type Answers = Pick<Application, "email" | "company" | "companyKind" | "firstTask" | "locale" | "sourcePage"> & Partial<Pick<Application, keyof typeof OPTIONAL_ANSWERS>>;

/**
 * Stores the one application of an email. It changes a pending application or replaces one whose time is up, never
 * a decided one. A pending application keeps the answers this source did not ask for; a replaced one loses them.
 */
export async function saveEarlyAccessApplication(answers: Answers): Promise<void> {
  const now = new Date();
  const values = { ...OPTIONAL_ANSWERS, ...answers, createdAt: now };
  const over = earlyAccessRetentionOver(now);
  const kept = Object.fromEntries((Object.keys(OPTIONAL_ANSWERS) as (keyof typeof OPTIONAL_ANSWERS)[]).filter(name => !(name in answers))
    .map(name => [name, sql`CASE WHEN ${over} THEN excluded.${sql.identifier(name)} ELSE ${table[name]} END`]));
  await db.insert(table).values(values).onConflictDoUpdate({
    target: table.email,
    // Clearing the old review keeps an expired approval and its link from carrying over to the new application.
    set: { ...answers, ...kept, createdAt: now, status: "pending", reviewedAt: null, tokenHash: null, approvalEmailSentAt: null },
    setWhere: and(isNull(table.claimedAt), or(eq(table.status, "pending"), over)),
  });
}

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
    role: value.role === "other" ? `Other: ${value.roleOther}` : value.role,
    companySize: value.companySize,
    companyKind: value.companyKind === "other" ? `Other: ${value.companyKindOther}` : value.companyKind,
    chatApps: [...new Set(value.chatApps.map(app => app === "other" ? `Other: ${value.chatAppsOther}` : app))],
    tools: [...new Set(value.tools.map(tool => tool === "other" ? `Other: ${value.toolsOther}` : tool))],
    firstTask: value.firstTask, locale: value.locale, sourcePage: value.sourcePage,
  });
  // One signal per accepted submission, even when a final decision means the stored row stays unchanged.
  captureAggregateEvent("waka_early_access_applied", {
    role: value.role, size: value.companySize, kind: value.companyKind,
    source_page: applicationSourceGroup(value.sourcePage),
  });
  return Response.json({ accepted: true }, { headers: { "Cache-Control": "no-store" } });
}
