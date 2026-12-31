import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, grantManualCredits, grantStripeCredits, readCreditBalance, revokePlatformCredits, sealChannelSecret, startGoal, tables, USAGE_ALERT_PREFIX, webThreadId } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestOrg } from "@waka/db/testing";
import { and, eq, like } from "drizzle-orm";

import { adminsForCredits } from "../../agent/lib/credit-notice";
import { recordTurnCharge } from "../../agent/lib/turn-credits";
import { memberAuth } from "../../agent/lib/whatsapp-auth";
import { captureProductEvents } from "../analytics/capture-fixture";
import { captureEvents } from "../event-log-fixture";
import { notifyCreditBalance, notifyTopUpLimit } from "../api/billing-balance";
import { creditDm } from "./credit-dm";
import { readLowCreditNotice } from "./low-credit-notice";
import { getStripeConnection, resetStripeForTests } from "./stripe";
import { lockTeamBilling } from "./top-ups";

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
    await db.insert(tables.member).values({ id: "m-" + id, organizationId: orgId, userId: id, role, createdAt: new Date(users.length) });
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
  };
  const periodStart = new Date(Date.now() - DAY_MS);
  await period(periodStart, 1_000);

  const emails: Email[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(url), "https://api.resend.com/emails");
    emails.push(JSON.parse(String(init?.body)));
    return new Response();
  });
  const memberId = "m-" + users[0];
  const auth = { current: memberAuth("waka-web", { orgId, userId: users[0]!, memberId }, { webThreadId: webThreadId(memberId) }) };
  /** Spends credits in one charge and returns the emails it caused. */
  const spend = async (credits: number, sessionId = randomUUID()) => {
    emails.length = 0;
    const sent: Promise<boolean>[] = [];
    await recordTurnCharge({ auth, sessionId, turnId: "turn_0", chargeId: "model:step", costMicrosUsd: credits * CREDIT }, (input) => {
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
  return { orgId, spend, period, autoTopUp, users };
}

const inEnglish = (emails: Email[]) => emails.find(({ to }) => to[0]!.startsWith("en-"))!;

test("emails verified admins once at 70% and once at 90% of the balance after the last top-up, in credits only", async t => {
  const { spend } = await planTeam(t);
  assert.deepEqual(await spend(690), []);
  const at70 = await spend(10);
  assert.deepEqual(at70.map(({ to }) => to[0]!.split("-").slice(0, -5).join("-")).sort(), ["de-admin-true", "en-admin-true", "pt-BR-admin-true", "zh-admin-true"]);
  for (const { subject, text, html } of at70) {
    assert.match(subject, /30/); // Percent left.
    assert.match(text, /300/); // Credits left.
    assert.match(text, /http:\/\/localhost:3000\/billing\?org=[\w-]+\n\n.*\btest\b/); // Someone can be an admin of several teams.
    assert.doesNotMatch(text, /handled|处理了|atendi|bearbeitet/); // Two requests are too few to mention.
    assert.doesNotMatch(subject + text + html.replace(/<style[\s\S]*?<\/style>/g, ""), CURRENCY);
  }
  // 700 credits in the last 7 days: the remaining 300 last 3 more days.
  assert.match(inEnglish(at70).text, /^300 credits left, enough for about 3 more days at the last 7 days’ pace\. At zero credits, I’ll pause replies/);

  assert.deepEqual(await spend(50), []);
  assert.match(inEnglish(await spend(150)).subject, /10% left/);
  assert.deepEqual(await spend(20), []);
});

test("every kind of added credits counts and starts both levels over from the new balance", async t => {
  const { spend, period, orgId } = await planTeam(t);
  const added = {
    manual: () => grantManualCredits(orgId, BigInt(1_000 * CREDIT)),
    pack: () => grantStripeCredits(orgId, "in_" + randomUUID(), BigInt(1_000 * CREDIT), { source: "top_up" }),
    renewal: () => period(new Date(Date.now() - 60_000), 1_000),
  };
  assert.match(inEnglish(await spend(950)).subject, /5% left/); // The share that is left, not the level.
  for (const [kind, add] of Object.entries(added)) {
    await add();
    // 50 credits were left, so the team now has 1,050 in all.
    assert.deepEqual(await spend(734), [], kind);
    assert.match(inEnglish(await spend(1)).text, /^315 credits left/, kind);
    assert.match(inEnglish(await spend(210)).subject, /10% left/, kind);
    assert.deepEqual(await spend(55), [], kind);
  }
  await grantManualCredits(orgId, BigInt(950 * CREDIT));
  assert.match(inEnglish(await spend(1_000)).subject, /out of credits/);
});

test("credits taken back are not spending", async t => {
  const { spend, orgId } = await planTeam(t);
  const { id } = await grantManualCredits(orgId, BigInt(3_000 * CREDIT));
  assert.deepEqual(await spend(10), []);
  await revokePlatformCredits(id);
  assert.deepEqual(await spend(1), []);
  // 990 plan credits were left: the manual grant paid for neither charge.
  const { subject, text } = inEnglish(await spend(700));
  assert.match(subject, /29% left/);
  assert.match(text, /^289 credits left/);
});

test("credits that expire bring the alert forward", async t => {
  const { spend, orgId } = await planTeam(t);
  await grantManualCredits(orgId, BigInt(100 * CREDIT));
  assert.deepEqual(await spend(1), []);
  await db.update(tables.creditGrant).set({ expiresAt: new Date(0) }).where(and(eq(tables.creditGrant.organizationId, orgId), eq(tables.creditGrant.source, "subscription")));
  assert.match(inEnglish(await spend(1)).subject, /9% left/);
  assert.deepEqual(await spend(1), []);
});

test("a team that was already low before this rule only hears about the next level", async t => {
  const { spend, orgId } = await planTeam(t);
  await db.update(tables.creditGrant).set({ remainingMicros: BigInt(250 * CREDIT) }).where(eq(tables.creditGrant.organizationId, orgId));
  assert.deepEqual(await spend(10), []);
  assert.match(inEnglish(await spend(140)).subject, /10% left/);
});

test("concurrent charges take turns, and one that passes both levels sends only the higher one", async t => {
  const { spend } = await planTeam(t);
  const requests = (globalThis.fetch as unknown as { mock: { callCount(): number } }).mock;
  await Promise.all([1, 2, 3].map(() => spend(310)));
  assert.equal(requests.callCount(), 4); // The last of them passes both levels: one email per verified admin.
});

test("automatic top-up silences 70% and 90%", async t => {
  const { spend, autoTopUp } = await planTeam(t);
  await autoTopUp(true);
  assert.deepEqual(await spend(700), []);
  await autoTopUp(false);
  assert.match(inEnglish(await spend(200)).subject, /10% left/);
});

test("the temporary grace of an unpaid renewal does not alert, and paying it does not hide a level", async t => {
  const { spend, orgId } = await planTeam(t);
  const grace = (unpaidGrace: boolean) => db.update(tables.creditGrant).set({ unpaidGrace }).where(eq(tables.creditGrant.organizationId, orgId));
  assert.deepEqual(await spend(10), []);
  await grace(true);
  assert.deepEqual(await spend(700), []);
  await grace(false);
  assert.match(inEnglish(await spend(10)).subject, /28% left/);
});

test("a usage alert opens with what Setall did, then what is left and for how long", t => {
  t.mock.property(process, "env", { ...process.env, WAKA_CREDIT_USD: "0.0025" });
  const work = { requests: 1214, people: 11, docs: 7, automationRuns: 1 };
  const alert = (locale: "en" | "zh" | "pt-BR" | "de", hours: number | null, done: typeof work | null = work) => creditDm(locale, "org-1", {
    level: 70, remainingMicros: String(25_436 * CREDIT), baselineMicros: String(84_873 * CREDIT), work: done,
    runOutAt: hours === null ? null : new Date(Date.now() + hours * 3_600_000).toISOString(),
  }).text.split("\n");
  assert.deepEqual(alert("en", 8), [
    "Setall credits: 30% left",
    "Since credits were last added, I’ve handled 1,214 requests for 11 people, written 7 docs, and run 1 automation.",
    "25,436 credits left, enough for about 8 more hours at the last 7 days’ pace. At zero credits, I’ll pause replies and scheduled automations for the whole team.",
  ]);
  assert.deepEqual(alert("zh", 8), [
    "Setall 积分还剩 30%",
    "上次补充积分后，我为 11 位同事处理了 1,214 次请求，写了 7 份文档，跑了 1 次自动任务。",
    "还剩 25,436 积分，按最近 7 天的用量大约还能用 8 小时。积分用完后，我会暂停回复，全队按时间运行的自动任务也会暂停。",
  ]);
  assert.deepEqual(alert("pt-BR", 1), [
    "Créditos Setall: restam 30%",
    "Desde a última adição de créditos, atendi 1.214 solicitações de 11 pessoas, escrevi 7 documentos e executei 1 automação.",
    "Restam 25.436 créditos, suficientes para cerca de mais 1 hora no ritmo dos últimos 7 dias. Quando os créditos acabarem, vou pausar as respostas e as automações por horário de toda a equipe.",
  ]);
  assert.deepEqual(alert("de", 50), [
    "Setall-Guthaben: noch 30\u00a0%",
    "Seit dem letzten Aufladen habe ich 1.214 Anfragen von 11 Personen bearbeitet, 7 Dokumente geschrieben und 1 Automatisierung ausgeführt.",
    "Noch 25.436 Credits verfügbar. Beim Verbrauch der letzten 7 Tage reicht das noch für etwa 2 Tage. Bei null Credits pausiere ich Antworten und geplante Automatisierungen für das ganze Team.",
  ]);
  // Nothing done is left out, one person is not counted, and a team without a pace gets no estimate.
  assert.equal(alert("en", 8, { requests: 12, people: 1, docs: 0, automationRuns: 0 })[1], "Since credits were last added, I’ve handled 12 requests.");
  assert.match(alert("en", 24)[2]!, /about 1 more day at/);
  assert.match(alert("en", 0.2)[2]!, /about 1 more hour at/);
  assert.match(alert("en", null, null)[1]!, /^25,436 credits left\. At zero/);
  // Auto top-up can stop at its limit when nothing is left.
  assert.match(creditDm("en", "org-1", { limitLevel: 100, remainingMicros: "0", runOutAt: new Date().toISOString() }).text, /\nI’ve paused replies and scheduled automations for the whole team until you add credits\.$/);
});

type Post = {
  channel: string; text: string;
  blocks: { type: string; text?: { type: string; text: string }; elements?: { style?: string; text: { text: string }; url: string }[] }[];
};

async function slackTeam(t: TestContext) {
  const fixture = await planTeam(t);
  const { orgId, users } = fixture;
  process.env.CHANNEL_SECRET_KEY = "credit-alert-test";
  const team = "T" + randomUUID().replaceAll("-", "").toUpperCase();
  await db.insert(tables.slackConnection).values({
    organizationId: orgId, slackTeamId: team, slackTeamName: "Workspace", appId: "AAPP", botUserId: "UBOT",
    botTokenSealed: sealChannelSecret("xoxb-test"),
  });
  const posts: Post[] = [];
  const lookups: string[] = [];
  const slack = {
    async profile(index: number, email: string): Promise<Record<string, unknown>> {
      return { id: "U" + index, team_id: team, is_restricted: false, is_email_confirmed: true, profile: { email } };
    },
    async info(id: string): Promise<Record<string, unknown>> {
      return { ok: true, user: { id } };
    },
    async send(channel: string, signal?: AbortSignal | null) {
      signal?.throwIfAborted();
      return Response.json({ ok: true, channel: "D" + channel, ts: Date.now() + ".123456" });
    },
  };
  const mail = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "slack.com") return mail(input, init);
    const body = new URLSearchParams(String(init?.body));
    if (url.pathname.endsWith("/users.lookupByEmail")) {
      const email = body.get("email")!;
      lookups.push(email);
      return Response.json({ ok: true, user: await slack.profile(users.findIndex(id => email.includes(id)), email) });
    }
    if (url.pathname.endsWith("/users.info")) return Response.json(await slack.info(body.get("user")!));
    assert.equal(url.pathname, "/api/chat.postMessage");
    const channel = body.get("channel")!;
    posts.push({ channel, text: body.get("text")!, blocks: JSON.parse(body.get("blocks")!) });
    return slack.send(channel, init?.signal);
  });
  const events = captureProductEvents(t);
  const outcome = async (kind: string, expected: string) => {
    const event = await events.next();
    assert.deepEqual([event.event, event.distinct_id, event.properties.org_id, event.properties.kind, event.properties.outcome],
      ["waka_credit_dm_finished", "org:" + orgId, orgId, kind, expected]);
    assert.doesNotMatch(JSON.stringify(event), /example\.test|billing-auto|Setall credits|Private report/);
    return posts.splice(0);
  };
  return { ...fixture, team, lookups, slack, outcome, events, held: () => readLowCreditNotice(orgId, "admin-turn") };
}

test("five alert moments send localized link buttons only to verified admins and skip the chat line after full delivery", async t => {
  const { orgId, team, spend, users, autoTopUp, outcome, events, held } = await slackTeam(t);
  await startGoal({ app: "slack", organizationId: orgId, userId: users[0]!, memberId: "m-" + users[0], teamId: team, threadId: "CPRIVATE:123.456" },
    { title: "Private goal", instruction: "Review orders", plan: ["Check"], capMicros: BigInt(1000) });
  const labels = [
    ["Add credits", "Auto top-up settings", "Raise the limit", "automations"],
    ["充值", "自动充值设置", "调高上限", "自动任务"],
    ["Adicionar créditos", "Recarga automática", "Aumentar o limite", "automações"],
    ["Guthaben aufladen", "Automatisches Aufladen", "Limit erhöhen", "Automatisierungen"],
  ] as const;
  const usage = ["See usage", "查看用量", "Ver uso", "Verbrauch ansehen"];
  for (const [n, title] of ["Paused", "Private report", "First team task", "My task", "Third", "Later"].entries()) {
    const nextRunAt = new Date(Date.now() + (n + 1) * DAY_MS);
    const personal = n === 1 || n === 3;
    await db.insert(tables.reminder).values({
      organizationId: orgId, title, status: n ? "active" : "paused", nextRunAt, kind: "once", localStart: nextRunAt, timeZone: "UTC",
      instruction: "Never display instructions", visibility: personal ? "personal" : "org", createdByUserId: users[n === 1 ? 4 : 0],
    });
  }
  for (const moment of [70, 90, 80, 100, "empty"] as const) {
    const budget = moment === 80 || moment === 100;
    if (budget) {
      await autoTopUp(true);
      await Promise.all([notifyTopUpLimit(orgId, moment), notifyTopUpLimit(orgId, moment)]);
    } else {
      const session = randomUUID();
      await Promise.all([1, 2].map(() => spend(moment === 70 ? 700 : moment === 90 ? 200 : 100, session)));
    }
    const posts = await outcome(budget ? "budget" : moment === "empty" ? "empty" : "usage", "all");
    assert.deepEqual(posts.map(post => post.channel).sort(), ["U0", "U1", "U2", "U3"]);
    for (const { channel, text, blocks } of posts) {
      const [add, auto, raise, pause] = labels[Number(channel.slice(1))]!;
      const buttons = blocks.at(-1)!.elements!;
      assert.deepEqual(buttons.map(b => [b.text.text, b.style, b.url]), [
        [add, "primary", `http://localhost:3000/billing?org=${orgId}#billing-credits`],
        ...(budget ? [] : [[usage[Number(channel.slice(1))], undefined, `http://localhost:3000/billing?tab=usage&org=${orgId}`]]),
        [budget ? raise : auto, undefined, `http://localhost:3000/billing?org=${orgId}#billing-auto`],
      ]);
      assert.ok(text.includes(pause), text);
      if (moment !== 100 && moment !== "empty") assert.ok(blocks[0]!.text!.text.includes(String(budget ? moment : 100 - moment)));
      assert.doesNotMatch(text, CURRENCY);
      if (moment !== "empty") assert.match(text, moment === 70 ? /300/ : /100/);
      const body = blocks.map(b => b.text?.text).join("\n");
      assert.doesNotMatch(body, /Private report|Private goal|Never display|task/);
    }
    if (moment === 70) assert.match(posts.find(p => p.channel === "U0")!.text, /about 3 more days/);
    assert.equal(await held(), null);
  }
  await events.none();
});

test("members read that the admins know only after the DM about an empty balance reached all of them", async t => {
  const { orgId, spend, outcome, slack, users } = await slackTeam(t);
  await db.update(tables.user).set({ name: "Rin <!channel>" }).where(eq(tables.user.id, users[0]!));
  for (const [i, name] of ["Ari", "Bo", "Cleo"].entries()) await db.update(tables.user).set({ name }).where(eq(tables.user.id, users[i + 1]!));
  const names = "Rin !channel, Ari, Bo, …";
  const { send } = slack;
  slack.send = async (channel, signal) => channel === "U1" ? Response.json({ ok: false, error: "missing_scope" }) : send(channel, signal);
  await spend(1_000);
  await outcome("empty", "partial");
  assert.equal(await adminsForCredits(orgId, "en"), `Ask an admin (${names}) to add credits.`);
  slack.send = send;
  await grantManualCredits(orgId, BigInt(100 * CREDIT));
  await spend(100);
  await outcome("empty", "all");
  assert.deepEqual(await Promise.all((["en", "zh", "pt-BR", "de"] as const).map(locale => adminsForCredits(orgId, locale))), [
    `I’ve told the admins (${names}).`, `已通知管理员（${names}）。`, `Já avisei os administradores (${names}).`, `Die Admins (${names}) sind informiert.`,
  ]);
  assert.equal(await adminsForCredits(orgId, "en", false), "Ask an admin to add credits.", "outsiders may read along");
  await grantManualCredits(orgId, BigInt(100 * CREDIT));
  assert.equal(await adminsForCredits(orgId, "en"), `Ask an admin (${names}) to add credits.`);
});

test("the sent email and DM open with the work, also when nothing is left", async t => {
  const { spend, outcome } = await slackTeam(t);
  for (let i = 0; i < 9; i++) assert.deepEqual(await spend(1), []);
  const opening = (requests: number) => ({
    "en-": `Since credits were last added, I’ve handled ${requests} requests.`, "zh-": `上次补充积分后，我处理了 ${requests} 次请求。`,
    "pt-BR-": `Desde a última adição de créditos, atendi ${requests} solicitações.`, "de-": `Seit dem letzten Aufladen habe ich ${requests} Anfragen bearbeitet.`,
  });
  for (const [requests, credits, kind, then] of [
    [10, 691, "usage", /^300 credits left/], [11, 300, "empty", /^I’ve paused replies and scheduled automations/],
  ] as const) {
    const emails = await spend(credits);
    for (const [locale, line] of Object.entries(opening(requests))) {
      const { text, html } = emails.find(({ to }) => to[0]!.startsWith(locale))!;
      assert.ok(text.startsWith(line + "\n\n") && html.includes(line), text);
    }
    const lines = (await outcome(kind, "all")).find(post => post.channel === "U0")!.text.split("\n");
    assert.equal(lines[1], opening(requests)["en-"]);
    assert.match(lines[2]!, then);
  }
});

test("Slack checks the same five admins even without email, rejecting guests, removed, deactivated and demoted accounts", async t => {
  const { orgId, users, lookups, slack, spend, outcome, held } = await slackTeam(t);
  const logs = captureEvents(t);
  delete process.env.RESEND_API_KEY;
  for (let i = 0; i < 2; i++) {
    const id = randomUUID();
    users.push(id);
    await db.insert(tables.user).values({ id, email: id + "@example.test", emailVerified: true, name: "Admin" });
    await db.insert(tables.member).values({ id, userId: id, organizationId: orgId, role: "admin", createdAt: new Date(Date.now() + (i + 1) * DAY_MS) });
  }
  const original = slack.profile;
  slack.profile = async (index, email) => {
    if (index === 2) await db.delete(tables.member).where(eq(tables.member.userId, users[index]!));
    if (index === 3) await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.userId, users[index]!));
    return { ...await original(index, email), is_restricted: index === 0, deleted: index === 1 };
  };
  assert.deepEqual(await spend(700), []);
  assert.deepEqual((await outcome("usage", "partial")).map(p => p.channel), ["U6"]);
  assert.deepEqual(lookups.map(email => users.findIndex(id => email.includes(id))).sort(), [0, 1, 2, 3, 6]);
  assert.equal((await held())?.kind, "low");
  slack.profile = original;
  await spend(200);
  await outcome("usage", "all");
  assert.equal(await held(), null, "a later fully delivered alert replaces the earlier warning");
  assert.deepEqual(logs, []);
});

test("a missing account, mismatched workspace, channel ID or unconfirmed address never receives a credit DM", async t => {
  const { orgId, slack, spend, outcome, held } = await slackTeam(t);
  const logs = captureEvents(t);
  const original = slack.profile;
  slack.profile = async (index, email) => ({
    ...await original(index, email), ...[{ profile: {} }, { team_id: "TOTHER" }, { id: "CROOM" }, { is_email_confirmed: false }][index],
  });
  assert.equal((await spend(900)).length, 4);
  assert.deepEqual(await outcome("usage", "none"), []);
  assert.equal((await held())?.kind, "low");
  slack.profile = async (index, email) => ({ ...await original(index, email), is_email_confirmed: undefined });
  await notifyTopUpLimit(orgId, 100);
  assert.deepEqual(await outcome("budget", "none"), []);
  assert.equal((await held())?.kind, "capped");
  assert.deepEqual(logs, []);
});

test("Slack failures stay in the background, log once and preserve the charge, email and chat fallback", async t => {
  const { slack, spend, orgId, outcome, held } = await slackTeam(t);
  const logs = captureEvents(t);
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms: number) => timeout(ms === 3_000 ? 100 : ms));
  const release = Promise.withResolvers<void>();
  slack.send = async (channel, signal) => {
    await release.promise;
    if (channel === "U0") return new Response("", { status: 429, headers: { "retry-after": "60" } });
    if (channel === "U1") return Response.json({ ok: false, error: "missing_scope" });
    if (channel === "U2") throw new Error("sensitive provider details");
    signal!.throwIfAborted();
    await new Promise(resolve => signal!.addEventListener("abort", resolve, { once: true }));
    throw signal!.reason;
  };
  assert.equal((await spend(700)).length, 4);
  assert.equal(await readCreditBalance(orgId), BigInt(300 * CREDIT));
  release.resolve();
  assert.equal((await outcome("usage", "none")).length, 4);
  assert.equal((await held())?.kind, "low");
  assert.deepEqual(logs.map(log => log.attributes), [{ event: "channel.send_failed", platform: "slack", reason: "credit_dm" }]);
});

test("a thrown Slack lookup logs once, but a missing account does not", async t => {
  const { slack, spend, outcome, held } = await slackTeam(t);
  const logs = captureEvents(t);
  slack.profile = async () => { throw new Error("sensitive provider details"); };
  await spend(700);
  assert.deepEqual(await outcome("usage", "none"), []);
  assert.equal((await held())?.kind, "low");
  assert.deepEqual(logs.map(e => e.attributes), [{ event: "channel.send_failed", platform: "slack", reason: "credit_dm" }]);
  slack.profile = async () => ({});
  await spend(200);
  assert.deepEqual(await outcome("usage", "none"), []);
  assert.equal(logs.length, 1);
});

test("Slack may leave the confirmed flag out of an email lookup, so the user's own record decides", async t => {
  const { slack, spend, outcome } = await slackTeam(t);
  const original = slack.profile;
  slack.profile = async (index, email) => ({ ...await original(index, email), is_email_confirmed: undefined });
  slack.info = async id => ({ ok: true, user: { id, is_email_confirmed: id !== "U1" } });
  await spend(700);
  assert.deepEqual((await outcome("usage", "partial")).map(post => post.channel).sort(), ["U0", "U2", "U3"]);
});

test("a team that runs out during another charge's payment is not told that work has paused", async t => {
  const { orgId, spend, lookups, events } = await slackTeam(t);
  await db.transaction(async tx => {
    await lockTeamBilling(tx, orgId);
    assert.equal((await spend(1_000)).length, 4);
    await grantStripeCredits(orgId, "in_" + randomUUID(), BigInt(CREDIT), { source: "auto_top_up" });
  });
  await events.none();
  assert.deepEqual(lookups, []);
});

test("automatic teams skip both usage DMs and billing-disabled teams send nothing", async t => {
  const { orgId, spend, autoTopUp, lookups, events } = await slackTeam(t);
  await autoTopUp(true);
  await spend(700);
  await spend(200);
  process.env.WAKA_BILLING = "0";
  await notifyTopUpLimit(orgId, 100);
  await notifyCreditBalance({ organizationId: orgId, alertOnly: true, alert: { level: 100, remainingMicros: "0" } });
  await events.none();
  assert.deepEqual(lookups, []);
});

test("without Slack the email and held warning still work, even with analytics disabled", async t => {
  const { orgId, spend } = await planTeam(t);
  const logs = captureEvents(t);
  const events = captureProductEvents(t);
  delete process.env.POSTHOG_KEY;
  assert.equal((await spend(700)).length, 4);
  assert.equal((await readLowCreditNotice(orgId, "admin-turn"))?.kind, "low");
  assert.deepEqual(logs, []);
  await events.none();
});
