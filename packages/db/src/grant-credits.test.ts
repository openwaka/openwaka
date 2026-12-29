import { db, hasDatabaseError, requireRow, transaction } from "./client";
import * as tables from "./schema";

import { and, eq, inArray, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, it } from "node:test";

import { deductCredits, ensureStarterCredits, grantManualCredits, grantStripeCredits, isPaidOrganization, readCreditBalance, readCreditPeriod, readStarterOffer, readStarterRewards, starterHourlyCapReached } from "./credit-grants";
import { readStarterHourlyCapMicros, readStarterStages } from "./credits";
import { starterSubjectHashes } from "./starter-claim";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";

const organizations: string[] = [];
const users: string[] = [];
after(async () => {
  await dropTestOrgs(organizations);
  await dropTestUsers(users);
  await db.$client.end();
});

it("issues starter credits once through concurrent billing checks and skips ineligible teams", async () => {
  const org = await makeTestOrg();
  const ineligible = await makeTestOrg();
  organizations.push(org, ineligible);
  await db.update(tables.organization).set({ starterCreditsEligible: false }).where(eq(tables.organization.id, ineligible));
  await ensureStarterCredits(ineligible);
  assert.equal(await db.$count(tables.creditGrant, eq(tables.creditGrant.organizationId, ineligible)), 0);
  assert.equal((await readCreditPeriod(ineligible)).amountMicros, 0n);
  assert.equal(await readStarterOffer(ineligible), null);
  assert.equal(await readStarterRewards(ineligible), null);
  const issued: string[] = [];
  const ensure = () => ensureStarterCredits(org, undefined, stage => issued.push(stage));
  await Promise.all([ensure(), ensure()]);
  assert.deepEqual(issued, ["signup"]);
  assert.equal(await readCreditBalance(org), 2_500_000n);
  assert.equal((await readCreditPeriod(org)).amountMicros, 2_500_000n);
});

it("counts Stripe subscriptions and historical purchases, excluding free credits and inactive plans", async () => {
  const org = await makeTestOrg();
  organizations.push(org);
  await ensureStarterCredits(org);
  await grantManualCredits(org, 100n);
  await db.insert(tables.subscription).values({ id: org, referenceId: org, plan: "basic", status: "active" });
  assert.equal(await isPaidOrganization(org), false);
  for (const status of ["canceled", "active", "past_due"]) {
    await db.update(tables.subscription).set({ stripeSubscriptionId: "sub_" + org, status }).where(eq(tables.subscription.id, org));
    assert.equal(await isPaidOrganization(org), status !== "canceled");
  }
  await ensureStarterCredits(org);
  assert.equal((await readStarterOffer(org))?.stages.find(stage => stage.stage === "team")?.unlocked, true);
  for (const source of ["top_up", "auto_top_up", "subscription"]) {
    const organizationId = await makeTestOrg();
    organizations.push(organizationId);
    assert.equal(await isPaidOrganization(organizationId), false);
    await db.insert(tables.creditGrant).values({
      organizationId, source, amountMicros: 100n, remainingMicros: 0n, stripeInvoiceId: "in_" + organizationId,
      expiresAt: source === "subscription" ? new Date(0) : null,
    });
    assert.equal(await isPaidOrganization(organizationId), true);
  }
});

it("unlocks the Slack, chat app and team stages once each, in any order, up to the configured total", async () => {
  const org = await makeTestOrg();
  const owner = await makeTestUser();
  const teammate = await makeTestUser();
  organizations.push(org);
  users.push(owner, teammate);
  await makeTestMember(org, owner);
  await ensureStarterCredits(org);
  assert.equal((await readStarterOffer(org))?.grantedMicros, 2_500_000n);
  assert.deepEqual((await readStarterOffer(org))?.stages, [
    { stage: "signup", amountMicros: 0n, unlocked: true },
    { stage: "slack", amountMicros: 10_000_000n, unlocked: false },
    { stage: "chat_app", amountMicros: 2_500_000n, unlocked: false },
    { stage: "team", amountMicros: 10_000_000n, unlocked: false },
  ]);

  await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, owner));
  await makeTestMember(org, teammate);
  for (const domain of ["SLACK.invalid", "teams.invalid", "whatsapp.invalid", "privaterelay.appleid.com", "private.icloud.com"]) {
    const id = await makeTestUser();
    users.push(id);
    await db.update(tables.user).set({ email: id + "@" + domain, emailVerified: true }).where(eq(tables.user.id, id));
    await makeTestMember(org, id);
  }
  await ensureStarterCredits(org);
  assert.equal(await readCreditBalance(org), 2_500_000n);
  await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, teammate));
  await Promise.all([ensureStarterCredits(org), ensureStarterCredits(org)]);
  assert.equal(await readCreditBalance(org), 12_500_000n);

  // A member's linked Telegram account unlocks the chat app stage, not the Slack one.
  await db.insert(tables.telegramBinding).values({ memberId: `m-${org}-${teammate}`, telegramUserId: `tg-${org}`, boundAt: new Date() });
  await ensureStarterCredits(org);
  assert.equal(await readCreditBalance(org), 15_000_000n);
  assert.deepEqual((await readStarterOffer(org))?.stages.map(({ unlocked }) => unlocked), [true, false, true, true]);
  // The rewards keep what each granted stage gave, with when, next to what the locked one would give.
  const rewards = await readStarterRewards(org);
  assert.deepEqual(rewards?.map(({ stage, amountMicros, unlockedAt }) => [stage, amountMicros, unlockedAt !== null]), [
    ["signup", 2_500_000n, true], ["slack", 10_000_000n, false], ["chat_app", 2_500_000n, true], ["team", 10_000_000n, true],
  ]);
  assert.ok(rewards!.every(({ unlockedAt }) => !unlockedAt || Math.abs(Date.now() - unlockedAt.getTime()) < 60_000));

  // A connected Slack workspace unlocks the Slack stage.
  await db.insert(tables.slackConnection).values({
    organizationId: org, slackTeamId: `T-${org}`, slackTeamName: "Starter", appId: "A_STARTER", botUserId: "B_STARTER", botTokenSealed: "sealed",
  });
  await Promise.all([ensureStarterCredits(org), ensureStarterCredits(org)]);
  assert.equal(await readCreditBalance(org), 25_000_000n);
  const sources = await db.query.creditGrant.findMany({ where: { organizationId: org }, columns: { source: true, amountMicros: true } });
  assert.deepEqual(sources.map(({ source, amountMicros }) => [source, amountMicros]).sort(), [
    ["starter", 2_500_000n], ["starter_chat_app", 2_500_000n], ["starter_slack", 10_000_000n], ["starter_team", 10_000_000n],
  ]);
  // Unlinking later never takes a stage back or grants it again.
  await db.delete(tables.telegramBinding).where(eq(tables.telegramBinding.memberId, `m-${org}-${teammate}`));
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, org));
  await ensureStarterCredits(org);
  assert.equal(await readCreditBalance(org), 25_000_000n);
  // The stages are spent after manual credits, oldest first, like the signup grant.
  await db.insert(tables.creditGrant).values({ organizationId: org, source: "manual", amountMicros: 1_000_000n, remainingMicros: 1_000_000n });
  await transaction((tx) => deductCredits(tx, org, 1_500_000n, 1_500_000));
  const left = await db.query.creditGrant.findMany({ where: { organizationId: org }, columns: { source: true, remainingMicros: true } });
  assert.deepEqual(Object.fromEntries(left.map(({ source, remainingMicros }) => [source, remainingMicros])), {
    manual: 0n, starter: 2_000_000n, starter_chat_app: 2_500_000n, starter_slack: 10_000_000n, starter_team: 10_000_000n,
  });
});

it("unlocks the chat app stage for a linked iMessage handle, not for a pending link code", async () => {
  const org = await makeTestOrg();
  const owner = await makeTestUser();
  organizations.push(org);
  users.push(owner);
  await makeTestMember(org, owner);
  const memberId = `m-${org}-${owner}`;
  await db.insert(tables.imessageBinding).values({ memberId, codeHash: `code-${org}`, codeExpiresAt: new Date(Date.now() + 600_000) });
  await ensureStarterCredits(org);
  assert.equal(await readCreditBalance(org), 2_500_000n);

  await db.update(tables.imessageBinding)
    .set({ codeHash: null, codeExpiresAt: null, handle: `+1555${org.slice(-7)}`, threadId: `chat-${org}`, line: "+15550000000", boundAt: new Date() })
    .where(eq(tables.imessageBinding.memberId, memberId));
  await ensureStarterCredits(org);
  assert.equal(await readCreditBalance(org), 5_000_000n);
  assert.equal(await db.$count(tables.creditGrant, and(eq(tables.creditGrant.organizationId, org), eq(tables.creditGrant.source, "starter_chat_app"))), 1);
});

it("unlocks a stage once for each Slack workspace and chat account, also after it moves to another team", async () => {
  const [first, second, third] = [await makeTestOrg(), await makeTestOrg(), await makeTestOrg()];
  const [ada, ben] = [await makeTestUser(), await makeTestUser()];
  organizations.push(first, second, third);
  users.push(ada, ben);
  await makeTestMember(first, ada);
  await makeTestMember(second, ben);
  const connect = (organizationId: string, slackTeamId: string) => db.insert(tables.slackConnection).values({
    organizationId, slackTeamId, slackTeamName: "Moved", appId: "A_MOVED", botUserId: "B_MOVED", botTokenSealed: "sealed",
  });
  const link = (organizationId: string, userId: string, telegramUserId: string) =>
    db.insert(tables.telegramBinding).values({ memberId: `m-${organizationId}-${userId}`, telegramUserId, boundAt: new Date() });
  const workspace = `T-${first}`, chat = `tg-${first}`;

  await connect(first, workspace);
  await link(first, ada, chat);
  await Promise.all([ensureStarterCredits(first), ensureStarterCredits(first)]);
  assert.equal(await readCreditBalance(first), 15_000_000n);

  // The same person signs up again and moves both to a new team.
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, first));
  await db.delete(tables.telegramBinding).where(eq(tables.telegramBinding.telegramUserId, chat));
  await connect(second, workspace);
  await link(second, ben, chat);
  await ensureStarterCredits(second);
  assert.equal(await readCreditBalance(second), 2_500_000n, "only the sign-up stage");
  assert.deepEqual((await readStarterRewards(second))?.map(({ stage }) => stage), ["signup", "team"], "no credits are promised for them either");

  // A team keeps what it has, and another workspace still unlocks the stage.
  await ensureStarterCredits(first);
  assert.equal(await readCreditBalance(first), 15_000_000n);
  await db.update(tables.slackConnection).set({ slackTeamId: `T-${second}` }).where(eq(tables.slackConnection.organizationId, second));
  await ensureStarterCredits(second);
  assert.equal(await readCreditBalance(second), 12_500_000n);

  // Deleting the team does not free its workspace.
  await dropTestOrgs([second]);
  await connect(third, `T-${second}`);
  await ensureStarterCredits(third);
  assert.equal(await readCreditBalance(third), 2_500_000n);
});

it("uses up one chat account for each grant, and none when a concurrent call already made it", async () => {
  const [first, second, third] = [await makeTestOrg(), await makeTestOrg(), await makeTestOrg()];
  const [ada, ben] = [await makeTestUser(), await makeTestUser()];
  organizations.push(first, second, third);
  users.push(ada, ben);
  for (const user of [ada, ben]) await makeTestMember(first, user);
  await makeTestMember(second, ada);
  await makeTestMember(third, ben);
  const bind = (organizationId: string, userId: string) => db.insert(tables.telegramBinding)
    .values({ memberId: `m-${organizationId}-${userId}`, telegramUserId: `tg-${userId}`, boundAt: new Date() });
  const amounts = { signup: 0n, slack: 0n, chat_app: 2_500_000n, team: 0n };
  await bind(first, ada);
  await bind(first, ben);
  await Promise.all(Array.from({ length: 4 }, () => ensureStarterCredits(first, amounts)));
  assert.equal(await readCreditBalance(first), 2_500_000n);

  // Of the two accounts one is used up; the other still brings its own first team the stage.
  await db.delete(tables.telegramBinding).where(inArray(tables.telegramBinding.telegramUserId, [`tg-${ada}`, `tg-${ben}`]));
  await bind(second, ada);
  await bind(third, ben);
  await Promise.all([second, third].map((team) => ensureStarterCredits(team, amounts)));
  assert.deepEqual([await readCreditBalance(second), await readCreditBalance(third)].sort(), [0n, 2_500_000n]);
});

it("grants nothing for a workspace that another team claims at the same moment", async () => {
  const org = await makeTestOrg();
  organizations.push(org);
  await db.insert(tables.slackConnection).values({
    organizationId: org, slackTeamId: `T-${org}`, slackTeamName: "Raced", appId: "A_RACED", botUserId: "B_RACED", botTokenSealed: "sealed",
  });
  const [identityHash] = starterSubjectHashes([`slack:T-${org}`]).primaryHashes;
  let pending: Promise<void> | undefined;
  await transaction(async (tx) => {
    await tx.insert(tables.starterCreditClaim).values({ identityHash });
    pending = ensureStarterCredits(org, { signup: 0n, slack: 10_000_000n, chat_app: 0n, team: 0n });
    // The call cannot see this claim yet and waits for it with its own grant already written.
    for (let waiting = 0, tries = 0; !waiting && tries < 100; tries++) {
      const [row] = await db.execute<{ waiting: number }>(sql`SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%starter_credit_claim%'`, "objects");
      waiting = row.waiting;
    }
  });
  await pending;
  assert.equal(await db.$count(tables.creditGrant, eq(tables.creditGrant.organizationId, org)), 0);
});

it("gives no further stages to a team whose earlier starter grant already covers the total", async () => {
  const org = await makeTestOrg();
  const owner = await makeTestUser();
  const teammate = await makeTestUser();
  organizations.push(org);
  users.push(owner, teammate);
  await db.update(tables.user).set({ emailVerified: true }).where(inArray(tables.user.id, [owner, teammate]));
  await db.insert(tables.creditGrant).values({ organizationId: org, source: "starter", amountMicros: 25_000_000n, remainingMicros: 25_000_000n });
  await makeTestMember(org, owner);
  await makeTestMember(org, teammate);
  await ensureStarterCredits(org);
  assert.equal(await readCreditBalance(org), 25_000_000n);
  assert.deepEqual((await readStarterOffer(org))?.stages.map(({ amountMicros }) => amountMicros), [0n, 0n, 0n, 0n]);

  // Turning a stage off (amount 0) and capping the rest at what is left of the total.
  const capped = await makeTestOrg();
  organizations.push(capped);
  const amounts = { signup: 1_000_000n, slack: 0n, chat_app: 0n, team: 2_000_000n };
  await ensureStarterCredits(capped, amounts);
  await db.insert(tables.creditGrant).values({ organizationId: capped, source: "manual", amountMicros: 1n, remainingMicros: 1n });
  await makeTestMember(capped, owner);
  await makeTestMember(capped, teammate);
  await ensureStarterCredits(capped, amounts);
  assert.equal(await readCreditBalance(capped), 3_000_001n);
  assert.equal(await db.$count(tables.creditGrant, and(eq(tables.creditGrant.organizationId, capped), eq(tables.creditGrant.source, "starter_chat_app"))), 0);
});

it("rejects a second grant of the same stage and reads stage amounts as decimal dollars", async () => {
  const org = await makeTestOrg();
  organizations.push(org);
  for (const source of ["starter_slack", "starter_team"] as const) {
    const stage = { organizationId: org, source, amountMicros: 1n, remainingMicros: 1n };
    await db.insert(tables.creditGrant).values(stage);
    await assert.rejects(db.insert(tables.creditGrant).values(stage).returning().then(([row]) => requireRow(row)),
      (error: unknown) => hasDatabaseError(error, "23505", "credit_grant_one_starter_stage_per_org"));
  }
  assert.deepEqual(readStarterStages({}), { signup: 2_500_000n, slack: 10_000_000n, chat_app: 2_500_000n, team: 10_000_000n });
  assert.deepEqual(readStarterStages({ WAKA_STARTER_USD: "25", WAKA_STARTER_SLACK_USD: "0", WAKA_STARTER_CHAT_APP_USD: "0", WAKA_STARTER_TEAM_USD: ".000001" }),
    { signup: 25_000_000n, slack: 0n, chat_app: 0n, team: 1n });
  for (const value of ["", "-1", "1e3", "0.0000001", "five"]) {
    assert.throws(() => readStarterStages({ WAKA_STARTER_TEAM_USD: value }), /WAKA_STARTER_TEAM_USD/, value);
  }
});

it("grants exact decimal USD from the CLI and rejects invalid amounts", async () => {
  const org = await makeTestOrg();
  organizations.push(org);
  const grant = (amount: string, ...args: string[]) =>
    spawnSync(process.execPath, ["--import", "tsx", "scripts/grant-credits.ts", "--", "--org", org, "--usd", amount, ...args], { encoding: "utf8" });
  for (const amount of ["0", "-5", "Infinity", "five", "0.0000001"]) {
    assert.equal(grant(amount).status, 1, amount);
  }
  assert.equal(await readCreditBalance(org), 0n);
  const result = grant("1.000001", "--expires", "2099-01-01");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "Balance: 1.000001 USD");
  const { source, expiresAt, amountMicros } = await db.query.creditGrant.findFirst({ where: { organizationId: org } }).then(requireRow);
  assert.equal(source, "manual");
  assert.equal(expiresAt?.toISOString(), "2099-01-01T00:00:00.000Z");
  assert.equal(amountMicros, 1_000_001n);
});

it("keeps automatic top-up settings complete and purchased grants tied to a non-expiring invoice", async () => {
  const organizationId = await makeTestOrg();
  organizations.push(organizationId);
  const fields = { autoTopUpAmountMicros: 10_000_000n, autoTopUpThresholdMicros: 0n, autoTopUpMonthlyLimitMicros: 9_999_999n };
  for (const data of [
    { autoTopUpAmountMicros: 10_000_000n },
    { ...fields, autoTopUpThresholdMicros: -1n },
    { ...fields, autoTopUpMonthlyLimitMicros: 0n },
    { ...fields, autoTopUpMonthlyLimitMicros: -1n },
    { ...fields, autoTopUpAmountMicros: 0n },
  ]) {
    await assert.rejects(db.update(tables.organization).set(data).where(eq(tables.organization.id, organizationId)).returning().then(([row]) => requireRow(row)), (error: unknown) => hasDatabaseError(error, "23514", "organization_auto_top_up_check"));
  }
  await db.update(tables.organization).set(fields).where(eq(tables.organization.id, organizationId)).returning().then(([row]) => requireRow(row));

  for (const source of ["top_up", "auto_top_up"]) {
    const data = { organizationId, source, amountMicros: 10_000_000n, remainingMicros: 10_000_000n };
    const stripeInvoiceId = `in_${source}_${organizationId}`;
    await assert.rejects(db.insert(tables.creditGrant).values(data).returning().then(([row]) => requireRow(row)), (error: unknown) => hasDatabaseError(error, "23514", "credit_grant_top_up_check"));
    await assert.rejects(db.insert(tables.creditGrant).values({ ...data, stripeInvoiceId, expiresAt: new Date() }).returning().then(([row]) => requireRow(row)), (error: unknown) => hasDatabaseError(error, "23514", "credit_grant_top_up_check"));
    await db.insert(tables.creditGrant).values({ ...data, stripeInvoiceId });
  }
});

it("classifies plan credits by UTC period boundaries in a non-UTC session", async () => {
  const organizationId = await makeTestOrg();
  organizations.push(organizationId);
  const periodStart = new Date("2099-01-01T00:00:00Z");
  const periodEnd = new Date("2099-02-01T00:00:00Z");
  const subscriptionId = "sub_" + organizationId;
  await db.insert(tables.subscription).values({
    id: subscriptionId, referenceId: organizationId, stripeSubscriptionId: subscriptionId,
    status: "active", plan: "basic", periodStart, periodEnd,
  });
  const expiresAt = new Date("2099-03-01T00:00:00Z");
  await grantStripeCredits(organizationId, "in_start_" + organizationId, 100n, { source: "subscription", createdAt: periodStart, expiresAt });
  await grantStripeCredits(organizationId, "in_end_" + organizationId, 200n, { source: "subscription", createdAt: periodEnd, expiresAt });
  const result = await db.transaction(async (db) => {
    await db.execute(sql`SET LOCAL TIME ZONE 'America/New_York'`);
    return readCreditPeriod(organizationId, db);
  });
  assert.equal(result.amountMicros, 100n);
  assert.equal(result.remainingMicros, 100n);
  assert.equal(result.subscriptionGrantIds.size, 1);
});

it("serializes credit deductions and rolls back a failed caller transaction", async () => {
  const organizationId = await makeTestOrg();
  organizations.push(organizationId);
  await grantManualCredits(organizationId, 100n);
  await grantManualCredits(organizationId, 500n, new Date("2000-01-01T00:00:00Z"));

  await assert.rejects(db.transaction(async (tx) => {
    await deductCredits(tx, organizationId, 20n, 10);
    throw new Error("write failed");
  }), /write failed/);
  assert.equal(await readCreditBalance(organizationId), 100n);

  const deduct = () => db.transaction((tx) => deductCredits(tx, organizationId, 60n, 30));
  const results = await Promise.all([deduct(), deduct()]);
  assert.deepEqual(results.sort((a, b) => Number(b.before - a.before)), [
    { before: 100n, after: 40n, requested: 60n, costDeltaMicros: 30 },
    { before: 40n, after: 0n, requested: 60n, costDeltaMicros: 30 },
  ]);
  assert.equal(await readCreditBalance(organizationId), 0n);
});

it("shares one workspace grant across Teams, Slack and a later Teams reconnect", async () => {
  const org = await makeTestOrg();
  organizations.push(org);
  const tenant = { organizationId: org, teamsTenantId: "tenant-" + org };
  await db.insert(tables.teamsConnection).values(tenant);
  await Promise.all([ensureStarterCredits(org), ensureStarterCredits(org)]);
  assert.equal(await readCreditBalance(org), 12_500_000n);
  await db.insert(tables.slackConnection).values({
    organizationId: org, slackTeamId: "T-" + org, slackTeamName: "Workspace",
    appId: "A", botUserId: "B", botTokenSealed: "sealed",
  });
  await ensureStarterCredits(org);
  await db.delete(tables.teamsConnection).where(eq(tables.teamsConnection.organizationId, org));
  await db.insert(tables.teamsConnection).values(tenant);
  await ensureStarterCredits(org);
  assert.equal(await readCreditBalance(org), 12_500_000n);
  assert.equal(await db.$count(tables.creditGrant, and(eq(tables.creditGrant.organizationId, org),
    eq(tables.creditGrant.source, "starter_slack"))), 1);
});

it("pauses starter grants when the rolling 1-hour site-wide cap is reached and resumes after the window", async (t) => {
  assert.equal(readStarterHourlyCapMicros({}), null);
  assert.equal(readStarterHourlyCapMicros({ WAKA_STARTER_HOURLY_CAP_USD: "0" }), null);
  assert.equal(readStarterHourlyCapMicros({ WAKA_STARTER_HOURLY_CAP_USD: "50" }), 50_000_000n);
  assert.throws(() => readStarterHourlyCapMicros({ WAKA_STARTER_HOURLY_CAP_USD: "-5" }), /WAKA_STARTER_HOURLY_CAP_USD/);

  // Measure any starter grants already present in this test run's last hour so the test is order-independent.
  const [baseline] = await db.execute<{ total: string }>(sql`
    SELECT COALESCE(SUM("amountMicros"), 0)::bigint AS total
    FROM credit_grant
    WHERE source IN ('starter', 'starter_slack', 'starter_chat_app', 'starter_team')
      AND "createdAt" >= now() - interval '1 hour'
  `, "objects");
  const capUsd = ((BigInt(baseline.total) + 3_000_000n) / 1_000_000n).toString();
  const capMicros = BigInt(capUsd) * 1_000_000n;
  t.mock.property(process, "env", { ...process.env, WAKA_STARTER_HOURLY_CAP_USD: capUsd });

  const [first, second] = [await makeTestOrg(), await makeTestOrg()];
  organizations.push(first, second);
  const amounts = { signup: 2_000_000n, slack: 0n, chat_app: 0n, team: 0n };
  const capped: Array<{ stage: string; cap: bigint }> = [];

  await ensureStarterCredits(first, amounts, undefined, (stage, cap) => capped.push({ stage, cap }));
  assert.equal(await readCreditBalance(first), 2_000_000n);
  assert.equal(capped.length, 0);

  // Second grant ($2) would push recent issuance past the cap ($3 headroom) -> paused.
  await ensureStarterCredits(second, amounts, undefined, (stage, cap) => capped.push({ stage, cap }));
  assert.equal(await readCreditBalance(second), 0n);
  assert.deepEqual(capped, [{ stage: "signup", cap: capMicros }]);
  assert.equal(await starterHourlyCapReached(capMicros, db, amounts), true);

  // Aging the first grant past 1 hour restores headroom.
  await db.update(tables.creditGrant)
    .set({ createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) })
    .where(eq(tables.creditGrant.organizationId, first));
  await ensureStarterCredits(second, amounts);
  assert.equal(await readCreditBalance(second), 2_000_000n);
});
