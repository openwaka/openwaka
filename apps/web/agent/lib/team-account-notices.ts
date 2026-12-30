import { db, tables } from "@waka/db";
import { connectedAccountMarker } from "@waka/protocol/web-chat";
import { and, asc, eq, gt, inArray, lte } from "drizzle-orm";

import { serviceAccounts } from "../../lib/api/service-tools";
import { CONNECTED_ACCOUNT_COPY } from "../../lib/connected-account-copy";
import { emailLocale, type Locale } from "../../lib/locale";
import { bestEffortNotice, sendNotice } from "../../lib/notification-emails";
import { aisaPlatformName } from "./aisa-sign-in";
import { cardText } from "./connector-approval-copy";
import { postSlackAdminCard } from "./skill-review";
import { slackConnectedAccountCard } from "./team-account-cards";
import { ACCOUNT_NOTICE, type AccountNotice } from "./team-account-connect";

/**
 * Tells the team's admins about a new ad or social account. The notices wait in `chat_state_cache` and go out with the
 * reminder schedule, whichever process saw the sign-in end. The sign-in modules must not import this one: the Slack and
 * Teams code it needs imports them.
 */

const cache = tables.chatStateCache;
const REQUEST_MS = 20_000;

/** Tells the admins about every account that was connected since the last run. A notice that reached nobody waits for the next one. */
export async function sendAccountNotices(limit = 50): Promise<void> {
  await db.delete(cache).where(and(eq(cache.keyPrefix, ACCOUNT_NOTICE), lte(cache.expiresAt, new Date())));
  const waiting = await db.select({ key: cache.cacheKey }).from(cache).where(and(eq(cache.keyPrefix, ACCOUNT_NOTICE), gt(cache.expiresAt, new Date()))).orderBy(asc(cache.updatedAt)).limit(limit);
  if (!waiting.length) return;
  // Two runs can overlap. Whoever takes a row sends it.
  const taken = await db.delete(cache).where(and(eq(cache.keyPrefix, ACCOUNT_NOTICE), inArray(cache.cacheKey, waiting.map(({ key }) => key)))).returning();
  await Promise.all(taken.map(async (row) => {
    try {
      await announce(JSON.parse(row.value) as AccountNotice, row.cacheKey);
    } catch {
      console.warn("[accounts] Could not tell the admins about a connected account");
      await db.insert(cache).values({ ...row, updatedAt: new Date() }).onConflictDoNothing();
    }
  }));
}

/** To every admin except the person who connected it: in web chat and in a Slack DM, or else by email. Throws when it reached none of them. */
async function announce({ product, orgId, userId, id, again }: AccountNotice, key: string) {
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
