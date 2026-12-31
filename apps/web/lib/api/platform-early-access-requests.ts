import { db, tables } from "@waka/db";
import { and, eq, sql } from "drizzle-orm";
import { earlyAccessSince } from "../early-access-config";
import { earlyAccessRetentionOver } from "../auth/early-access";
import { captureAggregateEvent } from "../analytics/product-server";
import { parseStrictJsonBody, parseStrictQuery } from "../contracts/http";
import {
  CreatePlatformEarlyAccessRequestBodySchema, GetPlatformEarlyAccessRequestQuerySchema, type PlatformEarlyAccessRequestResponse,
} from "../contracts/platform";
import { applicationSourceGroup, saveEarlyAccessApplication, storedChoice, storedChoices } from "./early-access";
import { platformJson, platformRequest } from "./platform-auth";

const table = tables.earlyAccessApplication;

/** An unused application whose time is up counts as gone, also before the daily cleanup has deleted it. */
async function requestOf(email: string): Promise<PlatformEarlyAccessRequestResponse["request"]> {
  const [row] = await db.select({ status: table.status, claimedAt: table.claimedAt, contactApp: table.contactApp }).from(table)
    .where(and(eq(table.email, email), sql`${earlyAccessRetentionOver(new Date())} IS NOT TRUE`));
  return row ? { status: row.status, claimed: row.claimedAt !== null, contactApp: row.contactApp } : null;
}

/** Takes an application from a connected service that has signed the person in. A decided one stays as it is. */
export async function createPlatformEarlyAccessRequest(request: Request): Promise<Response> {
  return platformRequest(request, async () => {
    const parsed = await parseStrictJsonBody(request, CreatePlatformEarlyAccessRequestBodySchema);
    if (!parsed.success) return platformJson({ error: "invalid_request" }, 400);
    const { role, roleOther, chatApps, chatAppsOther, tools, toolsOther, ...answers } = parsed.data;
    await saveEarlyAccessApplication({
      ...answers,
      ...(role && { role: storedChoice(role, roleOther) }),
      ...(chatApps && { chatApps: storedChoices(chatApps, chatAppsOther) }),
      ...(tools && { tools: storedChoices(tools, toolsOther) }),
    });
    captureAggregateEvent("waka_early_access_applied", { kind: parsed.data.companyKind, source_page: applicationSourceGroup(parsed.data.sourcePage) });
    return platformJson<PlatformEarlyAccessRequestResponse>({ request: await requestOf(parsed.data.email) });
  }, earlyAccessSince() !== null, "WAKA_APPLICATIONS_TOKEN");
}

/** How the application of one email stands, without its answers. */
export async function getPlatformEarlyAccessRequest(request: Request): Promise<Response> {
  return platformRequest(request, async () => {
    const parsed = parseStrictQuery(request, GetPlatformEarlyAccessRequestQuerySchema);
    if (!parsed.success) return platformJson({ error: "invalid_request" }, 400);
    return platformJson<PlatformEarlyAccessRequestResponse>({ request: await requestOf(parsed.data.email) });
  }, earlyAccessSince() !== null, "WAKA_APPLICATIONS_TOKEN");
}
