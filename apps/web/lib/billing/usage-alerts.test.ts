import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, grantStripeCredits, tables, USAGE_ALERT_PREFIX, webThreadId } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestOrg } from "@waka/db/testing";
import { and, eq, like } from "drizzle-orm";

import { recordTurnCharge } from "../../agent/lib/turn-credits";
import { memberAuth } from "../../agent/lib/whatsapp-auth";
import { notifyCreditBalance } from "../api/billing-balance";
import { getStripeConnection, resetStripeForTests } from "./stripe";

after(() => db.$client.end());

const DAY_MS = 86_400_000;
const CURRENCY = /\p{Sc}|\b(?:USD|EUR|BRL|dollars?|euros?|reais)\b|美元|欧元|雷亚尔/iu;
/** One credit, at the default WAKA_CREDIT_USD. */
const CREDIT = 2_500;

type Email = { to: string[]; subject: string; text: string; html: string };

/** A team on a plan of 1,000 credits, one verified admin per language, and a way to spend. */
async function planTeam(t: TestContext) {
  t.mock.property(process, "env", {
    ...process.env, WAKA_BILLING: "1", WAKA_CREDIT_USD: "0.0025", WAKA_CREDIT_MARKUP: "1", VERCEL: "", POSTHOG_KEY: "",
    RESEND_API_KEY: "re_test_fixture", RESEND_EMAIL_DOMAIN: "example.test", BETTER_AUTH_URL: "http://localhost:3000",
    STRIPE_SECRET_KEY: "sk_test_fixture", STRIPE_WEBHOOK_SECRET: "whsec_fixture", STRIPE_API_URL: "http://127.0.0.1:1",
  });
  resetStripeForTests();
  const stripe = getStripeConnection()!.stripe;
  t.mock.method(stripe.subscriptions, "retrieve", async () => ({ status: "active", currency: "usd" }));
  t.mock.method(stripe.prices, "list", async function* () {
    for (const [name, value, cents] of [["small", "10", 1250], ["large", "100", 12_000]] as const) yield {
      id: "price_" + name, active: true, lookup_key: "waka_topup_" + name, type: "one_time", currency: "usd",
      unit_amount: cents, metadata: { waka_value_usd: value },
    };
  });
  const orgId = await makeTestOrg();
  const users: string[] = [];
  t.after(async () => {
    await dropTestOrgs([orgId]);
    await dropTestUsers(users);
    await db.delete(tables.chatStateCache).where(and(eq(tables.chatStateCache.keyPrefix, USAGE_ALERT_PREFIX), like(tables.chatStateCache.cacheKey, orgId + ":%")));
    resetStripeForTests();
  });
  for (const [locale, role, emailVerified] of [
    ["en", "admin", true], ["zh", "admin", true], ["pt-BR", "admin", true], ["de", "admin", true], ["en", "member", true], ["en", "admin", false],
  ] as const) {
    const id = randomUUID();
    users.push(id);
    await db.insert(tables.user).values({ id, name: "Person", email: `${locale}-${role}-${emailVerified}-${id}@example.test`, emailVerified, locale });
    await db.insert(tables.member).values({ id: "m-" + id, organizationId: orgId, userId: id, role });
  }
  const subscriptionId = "sub_" + orgId;
  const period = async (start: Date, credits: number) => {
    const periodEnd = new Date(start.getTime() + 30 * DAY_MS);
    await db.insert(tables.subscription).values({
      id: subscriptionId, referenceId: orgId, stripeSubscriptionId: subscriptionId, status: "active", plan: "basic", periodStart: start, periodEnd,
    }).onConflictDoUpdate({ target: tables.subscription.id, set: { periodStart: start, periodEnd } });
    await grantStripeCredits(orgId, "in_" + randomUUID(), BigInt(credits * CREDIT), {
      source: "subscription", createdAt: new Date(start.getTime() + 1_000), expiresAt: new Date(periodEnd.getTime() + 30 * DAY_MS),
    });
    return periodEnd;
  };
  const periodStart = new Date(Date.now() - DAY_MS);
  const periodEnd = await period(periodStart, 1_000);

  const emails: Email[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(url), "https://api.resend.com/emails");
    emails.push(JSON.parse(String(init?.body)));
    return new Response();
  });
  const memberId = "m-" + users[0];
  const auth = { current: memberAuth("waka-web", { orgId, userId: users[0]!, memberId }, { webThreadId: webThreadId(memberId) }) };
  /** Spends credits in one charge and returns the emails it caused. */
  const spend = async (credits: number) => {
    emails.length = 0;
    const sent: Promise<boolean>[] = [];
    await recordTurnCharge({ auth, sessionId: randomUUID(), turnId: "turn_0", chargeId: "model:step", costMicrosUsd: credits * CREDIT }, (input) => {
      const promise = notifyCreditBalance(input);
      sent.push(promise);
      return promise;
    });
    for (const ok of await Promise.all(sent)) assert.ok(ok);
    return emails.slice();
  };
  const autoTopUp = (on: boolean) => db.update(tables.organization).set(on
    ? { autoTopUpMode: "card", autoTopUpAmountMicros: BigInt(10_000_000), autoTopUpThresholdMicros: BigInt(1), autoTopUpMonthlyLimitMicros: BigInt(20_000_000) }
    : { autoTopUpMode: null, autoTopUpAmountMicros: null, autoTopUpThresholdMicros: null, autoTopUpMonthlyLimitMicros: null },
  ).where(eq(tables.organization.id, orgId));
  return { orgId, spend, period, periodStart, periodEnd, autoTopUp };
}

const inEnglish = (emails: Email[]) => emails.find(({ to }) => to[0]!.startsWith("en-"))!;

test("emails verified admins once at 70% and once at 90% of the period's allowance, in credits only", async t => {
  const { spend, period, periodStart, periodEnd } = await planTeam(t);
  assert.deepEqual(await spend(690), []);
  const at70 = await spend(10);
  assert.deepEqual(at70.map(({ to }) => to[0]!.split("-").slice(0, -5).join("-")).sort(), ["de-admin-true", "en-admin-true", "pt-BR-admin-true", "zh-admin-true"]);
  for (const { subject, text, html } of at70) {
    assert.match(subject, /70/);
    assert.match(text, /700/); // Used.
    assert.match(text, /300/); // Left.
    assert.match(text, /http:\/\/localhost:3000\/billing$/);
    assert.doesNotMatch(subject + text + html.replace(/<style[\s\S]*?<\/style>/g, ""), CURRENCY);
  }
  const date = (value: Date) => value.toLocaleDateString("en", { dateStyle: "long", timeZone: "UTC" });
  const { text } = inEnglish(at70);
  assert.match(text, /has used 700 of its 1,000 included credits\./);
  // 700 credits in the last 7 days: the remaining 300 last 3 more days.
  assert.ok(text.includes(`runs out around ${date(new Date(Date.now() + 3 * DAY_MS))}`), text);
  assert.ok(text.includes(`The billing period ends on ${date(periodEnd)}.`), text);

  assert.deepEqual(await spend(50), []);
  assert.match(inEnglish(await spend(150)).subject, /90% used/);
  assert.deepEqual(await spend(20), []);

  // A larger plan in the same period lowers the share used. Reaching a level again stays quiet.
  await period(periodStart, 1_000);
  assert.deepEqual(await spend(500), []);
  assert.deepEqual(await spend(400), []);
});

test("a new billing period alerts again", async t => {
  const { spend, period } = await planTeam(t);
  assert.match(inEnglish(await spend(700)).subject, /70% used/);
  await period(new Date(Date.now() - 60_000), 1_000);
  // The rest of the last period rolls over and is spent first. It does not count towards the new allowance.
  assert.deepEqual(await spend(300), []);
  assert.deepEqual(await spend(690), []);
  assert.match(inEnglish(await spend(10)).text, /has used 700 of its 1,000 included credits\./);
});

test("a charge past both levels sends the higher one, and concurrent charges send one email", async t => {
  const { spend, orgId } = await planTeam(t);
  assert.match(inEnglish(await spend(950)).subject, /90% used/);
  assert.equal(await db.$count(tables.chatStateCache, like(tables.chatStateCache.cacheKey, orgId + ":%")), 1);

  const alert = { level: 70, remainingMicros: "1", usedMicros: "1", allowanceMicros: "1", periodKey: "race", periodEndsAt: null } as const;
  const requests = (globalThis.fetch as unknown as { mock: { callCount(): number } }).mock;
  const before = requests.callCount();
  await Promise.all([1, 2, 3].map(() => notifyCreditBalance({ organizationId: orgId, alert, alertOnly: true })));
  assert.equal(requests.callCount() - before, 4); // One per verified admin.
});

test("automatic top-up silences 70% and 90% without using them up", async t => {
  const { spend, autoTopUp, orgId } = await planTeam(t);
  await autoTopUp(true);
  assert.deepEqual(await spend(700), []);
  assert.equal(await db.$count(tables.chatStateCache, like(tables.chatStateCache.cacheKey, orgId + ":%")), 0);
  await autoTopUp(false);
  assert.match(inEnglish(await spend(200)).subject, /90% used/);
});

test("the temporary grace of an unpaid renewal is not a monthly allowance", async t => {
  const { spend, orgId } = await planTeam(t);
  await db.update(tables.creditGrant).set({ unpaidGrace: true }).where(eq(tables.creditGrant.organizationId, orgId));
  assert.deepEqual(await spend(950), []);
});
