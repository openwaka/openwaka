import { db, tables, toolPolicyStore } from "@waka/db";
import { and, asc, eq, gt, inArray, lte } from "drizzle-orm";

import { captureConversion } from "../../lib/analytics/server";
import { serviceAccounts } from "../../lib/api/service-tools";
import type { AisaProduct } from "../../lib/connect-link";
import { CONNECTED_ACCOUNT_COPY, type DisconnectStatus } from "../../lib/connected-account-copy";
import { emailLocale, type Locale } from "../../lib/locale";
import { bestEffortNotice, sendNotice } from "../../lib/notification-emails";
import { connectedAccountMarker } from "../../lib/web-chat";
import { AisaApiError, aisaApiConfigFromEnv, type AisaApiConfig } from "./aisa-api";
import { aisaPlatformName, disconnectAisaAccount } from "./aisa-sign-in";
import { cardText } from "./connector-approval-copy";
import { postSlackAdminCard } from "./skill-review";
import { teamAccountAccess, type TeamAccountActor } from "./team-account-access";
import { slackConnectedAccountCard } from "./team-account-cards";

/**
 * What happens to an ad or social account once its sign-in is complete. AIsa makes it available to the team at once, so
 * Waka checks the person again, disconnects an account they may not add, and tells the team's admins about the others.
 * The notices wait in `chat_state_cache` and go out with the reminder schedule, whichever process saw the sign-in end.
 */

/** A finished sign-in: who did it, the account it made, and the accounts the team had before. */
type Finished = {
  product: AisaProduct;
  orgId: string;
  userId: string;
  slack?: TeamAccountActor["slack"];
  sessionId: string;
  existing?: string[];
  id: string;
};
type Notice = { product: AisaProduct; orgId: string; userId: string; id: string; again: boolean };

const cache = tables.chatStateCache;
const NOTICE = "aisa-account-notice";
const NOTICE_MS = 24 * 60 * 60_000;
const REQUEST_MS = 20_000;

const signedInAgain = ({ existing, id }: Finished) => existing?.includes(id) ?? false;

/** Whether the account may stay. `last` accepts it when nobody could check the person, so that at least the admins hear about it. */
export async function admitAccount(config: AisaApiConfig, done: Finished, last: boolean, signal: AbortSignal): Promise<"allowed" | "refused" | "unverified"> {
  const { product, orgId, userId, slack, id } = done;
  const access = await teamAccountAccess({ organizationId: orgId, userId, slack }, "connect");
  if (access === "unverified") return last ? "allowed" : "unverified";
  // An account the team already had stays, whoever signed in to it again. The admins are told.
  if (access === "allowed" || signedInAgain(done)) return "allowed";
  try {
    await disconnectAisaAccount(config, { product, orgId, id }, signal);
  } catch (error) {
    // Another check was faster.
    if (!(error instanceof AisaApiError) || error.httpStatus !== 404) throw error;
  }
  return "refused";
}

/** The row that sendAccountNotices turns into messages. One sign-in makes one. */
export function noticeRow(done: Finished): typeof cache.$inferInsert {
  const { product, orgId, userId, sessionId, id } = done;
  const notice: Notice = { product, orgId, userId, id, again: signedInAgain(done) };
  return { keyPrefix: NOTICE, cacheKey: [orgId, product, sessionId].join(":"), value: JSON.stringify(notice), expiresAt: new Date(Date.now() + NOTICE_MS) };
}

/** Tells the admins about every account that was connected since the last run. A notice that reached nobody waits for the next one. */
export async function sendAccountNotices(limit = 50): Promise<void> {
  await db.delete(cache).where(and(eq(cache.keyPrefix, NOTICE), lte(cache.expiresAt, new Date())));
  const waiting = await db.select({ key: cache.cacheKey }).from(cache).where(and(eq(cache.keyPrefix, NOTICE), gt(cache.expiresAt, new Date()))).orderBy(asc(cache.updatedAt)).limit(limit);
  if (!waiting.length) return;
  // Two runs can overlap. Whoever takes a row sends it.
  const taken = await db.delete(cache).where(and(eq(cache.keyPrefix, NOTICE), inArray(cache.cacheKey, waiting.map(({ key }) => key)))).returning();
  await Promise.all(taken.map(async (row) => {
    try {
      await announce(JSON.parse(row.value) as Notice, row.cacheKey);
    } catch {
      console.warn("[accounts] Could not tell the admins about a connected account");
      await db.insert(cache).values({ ...row, updatedAt: new Date() }).onConflictDoNothing();
    }
  }));
}

/** To every admin except the person who connected it: in web chat and in a Slack DM, or else by email. Throws when it reached none of them. */
async function announce({ product, orgId, userId, id, again }: Notice, key: string) {
  const [organization, member, admins, accounts] = await Promise.all([
    db.query.organization.findFirst({ where: { id: orgId }, columns: { name: true } }),
    db.query.member.findFirst({ where: { organizationId: orgId, userId }, columns: { id: true }, with: { user: { columns: { name: true, email: true } } } }),
    db.query.member.findMany({
      where: { organizationId: orgId, role: "admin", userId: { ne: userId } }, columns: { id: true }, orderBy: { createdAt: "asc", id: "asc" },
      with: { user: { columns: { id: true, name: true, email: true, emailVerified: true, locale: true } } },
    }),
    serviceAccounts(orgId, product, AbortSignal.timeout(REQUEST_MS)),
  ]);
  const account = accounts.find(({ targetId }) => targetId === id);
  // Disconnected in the meantime: nothing to tell or to undo.
  if (!organization || !account) return;
  const facts = (locale: Locale) => ({
    member: member?.user.name.trim() || member?.user.email || CONNECTED_ACCOUNT_COPY[locale].someone,
    service: aisaPlatformName(product, account.platform), account: account.label, again,
  });
  const { deliverConnectedAccount } = await import("../channels/web");
  const reached = (send: Promise<unknown>) => send.then((sent) => sent !== null, () => false);
  const sent = await Promise.all(admins.map(async (admin) => {
    const locale = emailLocale(admin.user.locale);
    const title = CONNECTED_ACCOUNT_COPY[locale].title(facts(locale));
    const [web, slack] = await Promise.all([
      reached(deliverConnectedAccount(admin.id, key, `${connectedAccountMarker(product, id)}\n\n${cardText(title, "waka-web")}`)),
      reached(postSlackAdminCard(orgId, admin, slackConnectedAccountCard(product, id, cardText(title, "waka-slack"), locale))),
    ]);
    if (!slack && admin.user.emailVerified) {
      await bestEffortNotice(() => sendNotice(admin.user, (language) => ({
        kind: "account_connected", organizationId: orgId, accountKind: product, team: organization.name, ...facts(language),
      })));
    }
    return web || slack;
  }));
  if (sent.length && !sent.some(Boolean)) throw new Error("No admin could be told about the account.");
}

/** Disconnects one of the team's accounts, for the Integrations page and the notices. The ID never grants access: the role and the account are read here. */
export async function disconnectTeamAccount(actor: TeamAccountActor, product: AisaProduct, id: string, signal = AbortSignal.timeout(REQUEST_MS)): Promise<DisconnectStatus> {
  const { organizationId, userId } = actor;
  const access = await teamAccountAccess(actor, "manage");
  if (access !== "allowed") return access === "unverified" ? "failed" : "admin_required";
  const config = aisaApiConfigFromEnv();
  if (!config) return "failed";
  try {
    if (!(await serviceAccounts(organizationId, product, signal)).some(({ targetId }) => targetId === id)) return "gone";
    await disconnectAisaAccount(config, { product, orgId: organizationId, id }, signal);
  } catch (error) {
    if (!(error instanceof AisaApiError)) throw error;
    return error.httpStatus === 404 ? "gone" : error.outcome === "unknown" ? "unknown" : "failed";
  }
  await toolPolicyStore({ organizationId, source: product, targetId: id }).save(userId, "resetAll");
  captureConversion("waka_connector_disconnected", userId, undefined, { org_id: organizationId, connector: `aisa_${product}` });
  return "disconnected";
}
