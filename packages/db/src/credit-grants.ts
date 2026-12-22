import cuid from "cuid";
import * as tables from "./schema";
import { db as database, requireRow, type Database } from "./client";
import { eq, sql, type SQL } from "drizzle-orm";
type CreditGrant = typeof tables.creditGrant.$inferSelect;

import { readStarterStages, STARTER_SOURCES, STARTER_STAGES, type StarterSource, type StarterStage } from "./credits";

const activeAt = (time: SQL) => sql`"remainingMicros" > 0 AND ("expiresAt" IS NULL OR "expiresAt" > ${time})`;
const ACTIVE = activeAt(sql`now()`);
// When a write rechecks a row after waiting for a lock, it must see a revocation made after its transaction began.
const ACTIVE_AT_WRITE = activeAt(sql`clock_timestamp()`);
const STARTER_SOURCE_LIST = sql.join(STARTER_STAGES.map((stage) => sql`${STARTER_SOURCES[stage]}`), sql`, `);
const SPEND_ORDER = sql`
  "expiresAt" ASC NULLS LAST,
  CASE WHEN "expiresAt" IS NULL THEN CASE WHEN source = 'manual' THEN 10 WHEN source IN (${STARTER_SOURCE_LIST}) THEN 20 ELSE 0 END END,
  "createdAt", id
`;

/**
 * When each starter stage unlocks, as a condition on the team row `o`: at once for `signup`, a connected Slack workspace
 * or Microsoft Teams organization, a member's linked WhatsApp, Telegram or iMessage account, and a second member or a paid plan (an active or
 * past-due Stripe subscription).
 */
const STARTER_CONDITIONS: Record<StarterStage, SQL> = {
  signup: sql`true`,
  // Keep the historical grant source and unique index. Connecting both earns the same stage once.
  slack: sql`EXISTS (SELECT 1 FROM slack_connection s WHERE s."organizationId" = o.id)
    OR EXISTS (SELECT 1 FROM teams_connection t WHERE t."organizationId" = o.id)`,
  chat_app: sql`EXISTS (SELECT 1 FROM member m JOIN whatsapp_binding w ON w."memberId" = m.id
      WHERE m."organizationId" = o.id AND w."waUserId" IS NOT NULL)
    OR EXISTS (SELECT 1 FROM member m JOIN telegram_binding t ON t."memberId" = m.id
      WHERE m."organizationId" = o.id AND t."telegramUserId" IS NOT NULL)
    OR EXISTS (SELECT 1 FROM member m JOIN imessage_binding i ON i."memberId" = m.id
      WHERE m."organizationId" = o.id AND i.handle IS NOT NULL)`,
  team: sql`(SELECT count(*) FROM member m WHERE m."organizationId" = o.id) > 1
    OR EXISTS (SELECT 1 FROM subscription s WHERE s."referenceId" = o.id
      AND s."stripeSubscriptionId" IS NOT NULL AND s.status IN ('active', 'past_due'))`,
};
// Stage names are fixed identifiers from STARTER_STAGE_CONFIG, so they can name the result columns.
const STARTER_DUE = sql.join(STARTER_STAGES.map((stage) => sql`(${STARTER_CONDITIONS[stage]}) AS ${sql.raw(`"${stage}"`)}`), sql`, `);

type StarterOffer = {
  /** What the team has received of the offer so far. */
  grantedMicros: bigint;
  /** Each stage with its amount (capped so the stages never add up to more than the configured total) and whether its grant exists. */
  stages: { stage: StarterStage; amountMicros: bigint; unlocked: boolean }[];
};

type StarterState = { eligible: boolean; granted: StarterSource[]; grantedMicros: bigint; due: Record<StarterStage, boolean> };

/** Read what a team has been granted of its starter offer and which stages' unlock conditions hold now. */
async function readStarterState(organizationId: string, db: Database): Promise<StarterState | undefined> {
  const [row] = await db.execute<Omit<StarterState, "due"> & Record<StarterStage, boolean>>(sql`
    SELECT o."starterCreditsEligible" AS eligible,
      COALESCE(g.granted, '{}') AS granted, COALESCE(g.total, 0)::bigint AS "grantedMicros",
      ${STARTER_DUE}
    FROM organization o
    LEFT JOIN LATERAL (
      SELECT array_agg(source) AS granted, sum("amountMicros") AS total FROM credit_grant
      WHERE "organizationId" = o.id AND source IN (${STARTER_SOURCE_LIST})
    ) g ON true
    WHERE o.id = ${organizationId}
  `, "objects");
  if (!row) return undefined;
  const due = Object.fromEntries(STARTER_STAGES.map((stage) => [stage, row[stage] === true])) as Record<StarterStage, boolean>;
  return { eligible: row.eligible, granted: row.granted, grantedMicros: BigInt(row.grantedMicros), due };
}

/**
 * The stages still to grant, in order, each capped by what is left of the configured total. A team whose earlier
 * grant already covers the total (such as a one-time grant from before stages existed) gets nothing more.
 */
function starterOffer(state: StarterState, amounts: Record<StarterStage, bigint>) {
  let left = STARTER_STAGES.reduce((sum, stage) => sum + amounts[stage], BigInt(0)) - state.grantedMicros;
  return STARTER_STAGES.map((stage) => {
    const unlocked = state.granted.includes(STARTER_SOURCES[stage]);
    const amountMicros = unlocked ? BigInt(0) : amounts[stage] < left ? amounts[stage] : left > BigInt(0) ? left : BigInt(0);
    if (!unlocked) left -= amountMicros;
    return { stage, amountMicros, unlocked, due: state.due[stage] };
  });
}

/**
 * Issue every starter stage the team has unlocked and not yet received: the signup stage at once, the others when
 * their condition holds. Runs on each member turn, Billing request and setup progress read; a stage is one grant, made once (the unique
 * indexes absorb concurrent calls).
 */
export async function ensureStarterCredits(
  organizationId: string, amounts = readStarterStages(), onGranted?: (stage: StarterStage, micros: bigint) => void,
): Promise<void> {
  const state = await readStarterState(organizationId, database);
  if (!state?.eligible) return;
  for (const { stage, amountMicros, unlocked, due } of starterOffer(state, amounts)) {
    if (unlocked || !due || amountMicros <= BigInt(0)) continue;
    const inserted = await database.execute(sql`
      INSERT INTO credit_grant (id, "organizationId", source, "amountMicros", "remainingMicros")
      VALUES (${cuid()}, ${organizationId}, ${STARTER_SOURCES[stage]}, ${amountMicros}, ${amountMicros})
      ON CONFLICT DO NOTHING RETURNING id
    `, "objects");
    if (inserted.length) onGranted?.(stage, amountMicros);
  }
}

/** The team's starter offer for the Billing page, or null when the team is not eligible for one. */
export async function readStarterOffer(organizationId: string, amounts = readStarterStages(), db: Database = database): Promise<StarterOffer | null> {
  const state = await readStarterState(organizationId, db);
  if (!state?.eligible) return null;
  return {
    grantedMicros: state.grantedMicros,
    stages: starterOffer(state, amounts).map(({ stage, amountMicros, unlocked }) => ({ stage, amountMicros, unlocked })),
  };
}

export type StarterReward = {
  stage: StarterStage;
  /** What the stage's grant added, or what it will add once unlocked. */
  amountMicros: bigint;
  /** When the stage was granted, or null while it is locked. */
  unlockedAt: Date | null;
};

/** Each stage of the team's starter offer that has given or can still give credits, or null when the team is not eligible for one. */
export async function readStarterRewards(organizationId: string, amounts = readStarterStages(), db: Database = database): Promise<StarterReward[] | null> {
  const [offer, grants] = await Promise.all([
    readStarterOffer(organizationId, amounts, db),
    db.query.creditGrant.findMany({
      where: { organizationId, source: { in: Object.values(STARTER_SOURCES) } },
      columns: { source: true, amountMicros: true, createdAt: true },
    }),
  ]);
  if (!offer) return null;
  return offer.stages.flatMap(({ stage, amountMicros }): StarterReward[] => {
    const grant = grants.find(({ source }) => source === STARTER_SOURCES[stage]);
    if (grant) return [{ stage, amountMicros: grant.amountMicros, unlockedAt: grant.createdAt }];
    return amountMicros > BigInt(0) ? [{ stage, amountMicros, unlockedAt: null }] : [];
  });
}

export async function grantManualCredits(organizationId: string, amountMicros: bigint, expiresAt: Date | null = null, id?: string, db: Database = database) {
  return db
    .insert(tables.creditGrant)
    .values({ id, organizationId, source: "manual", amountMicros, remainingMicros: amountMicros, expiresAt })
    .returning()
    .then(([row]) => requireRow(row));
}

export async function revokePlatformCredits(id: string) {
  const [grant] = await database.execute<CreditGrant & { revokedMicros: bigint }>(sql`
    WITH active AS (
      SELECT id, "remainingMicros" FROM credit_grant
      WHERE id = ${id} AND source IN ('manual', 'top_up', 'auto_top_up') AND ${ACTIVE_AT_WRITE} FOR UPDATE
    )
    UPDATE credit_grant g SET "expiresAt" = clock_timestamp(),
      "remainingMicros" = CASE WHEN g.source IN ('top_up', 'auto_top_up') THEN 0 ELSE active."remainingMicros" END
    FROM active WHERE g.id = active.id
    RETURNING g.*, active."remainingMicros" AS "revokedMicros"
  `, "objects");
  return grant;
}

export type TopUpSource = "top_up" | "auto_top_up";

export async function grantStripeCredits(
  organizationId: string,
  stripeInvoiceId: string,
  amountMicros: bigint,
  grant: { source: "subscription"; expiresAt: Date; createdAt?: Date; unpaidGrace?: boolean } | { source: TopUpSource; createdAt?: Date },
  db: Database = database,
) {
  const { rowCount } = await db.insert(tables.creditGrant).values({ organizationId, stripeInvoiceId, amountMicros, remainingMicros: amountMicros, ...grant }).onConflictDoNothing();
  return rowCount === 1;
}

export function creditBalanceSql(organizationId: string | SQL) {
  return sql`
    SELECT COALESCE(SUM("remainingMicros"), 0)::text AS balance
    FROM credit_grant WHERE "organizationId" = ${organizationId} AND ${ACTIVE}
  `;
}

export async function readCreditBalance(organizationId: string, db: Database = database): Promise<bigint> {
  const [row] = await db.execute<{ balance: string }>(creditBalanceSql(organizationId), "objects");
  return BigInt(row!.balance);
}

type ActiveGrant = {
  id: string;
  source: StarterSource | "manual" | "subscription" | TopUpSource;
  amountMicros: bigint;
  remainingMicros: bigint;
  expiresAt: Date | null;
  createdAt: Date;
};

export function listActiveCreditGrants(organizationId: string, db: Database = database): Promise<ActiveGrant[]> {
  return db.execute<ActiveGrant>(sql`
    SELECT id, source, "amountMicros", "remainingMicros", "expiresAt", "createdAt"
    FROM credit_grant WHERE "organizationId" = ${organizationId} AND ${ACTIVE}
    ORDER BY ${SPEND_ORDER}
  `, "objects");
}

type PeriodGrant = { id: string; amountMicros: bigint; remainingMicros: bigint };

/**
 * The credits a team's current period started with: its plan grants, or without a current plan every starter stage granted
 * so far. `key` names the billing period, or is null while a renewal is unpaid and only its temporary grace is granted.
 */
export async function readCreditPeriod(organizationId: string, db: Database = database) {
  const [subscription, starter] = await Promise.all([
    db.execute<PeriodGrant & { unpaidGrace: boolean; expiresAt: Date; periodStart: Date | null; periodEnd: Date | null }>(sql`
      WITH current_period AS (
        SELECT "periodStart", "periodEnd" FROM subscription
        WHERE "referenceId" = ${organizationId} AND "stripeSubscriptionId" IS NOT NULL
          AND status NOT IN ('canceled', 'incomplete', 'incomplete_expired')
        ORDER BY "createdAt" DESC LIMIT 1
      ), active_plan_grants AS (
        SELECT id, "amountMicros", "remainingMicros", unpaid_grace AS "unpaidGrace", "createdAt", "expiresAt" FROM credit_grant
        WHERE "organizationId" = ${organizationId} AND source = 'subscription' AND "expiresAt" > now()
      )
      SELECT credit.id, credit."amountMicros", credit."remainingMicros", credit."unpaidGrace", credit."expiresAt",
        period."periodStart" AT TIME ZONE 'UTC' AS "periodStart", period."periodEnd" AT TIME ZONE 'UTC' AS "periodEnd"
      FROM active_plan_grants credit
      LEFT JOIN current_period period ON true
      WHERE CASE WHEN period."periodStart" IS NOT NULL AND period."periodEnd" IS NOT NULL
        THEN credit."createdAt" >= (period."periodStart" AT TIME ZONE 'UTC')
          AND credit."createdAt" < (period."periodEnd" AT TIME ZONE 'UTC')
        ELSE credit."expiresAt" = (SELECT "expiresAt" FROM active_plan_grants ORDER BY "createdAt" DESC, id DESC LIMIT 1)
      END
    `, "objects"),
    db.execute<PeriodGrant>(sql`
      SELECT id, "amountMicros", "remainingMicros" FROM credit_grant
      WHERE "organizationId" = ${organizationId} AND source IN (${STARTER_SOURCE_LIST})
    `, "objects"),
  ]);
  const grants: PeriodGrant[] = subscription.length ? subscription : starter;
  const total = (field: "amountMicros" | "remainingMicros") => grants.reduce((sum, grant) => sum + grant[field], BigInt(0));
  const amountMicros = total("amountMicros");
  const plan = subscription[0];
  return {
    subscriptionGrantIds: new Set(subscription.map(({ id }) => id)),
    grantIds: new Set(grants.map(({ id }) => id)),
    amountMicros,
    remainingMicros: total("remainingMicros"),
    key: !plan ? "starter:" + amountMicros
      : subscription.some((grant) => grant.unpaidGrace) ? null
        : (plan.periodEnd && plan.periodStart || plan.expiresAt).toISOString(),
    endsAt: plan?.periodStart && plan.periodEnd || null,
  };
}

export type CreditDeduction = {
  before: bigint; after: bigint; requested: bigint; costDeltaMicros: number;
  /** What each grant paid. */
  taken: { id: string; micros: bigint }[];
};

/** Deduct a segment's new spend while its write is still in the same transaction. */
export async function deductCredits(tx: Database, organizationId: string, delta: bigint, costDeltaMicros: number): Promise<CreditDeduction> {
  const grants = await tx.execute<{ id: string; remainingMicros: bigint }>(sql`
    SELECT id, "remainingMicros" FROM credit_grant
    WHERE "organizationId" = ${organizationId} AND ${ACTIVE_AT_WRITE}
    ORDER BY ${SPEND_ORDER}
    FOR UPDATE
  `, "objects");
  const before = grants.reduce((sum, grant) => sum + grant.remainingMicros, BigInt(0));
  const paid: CreditDeduction["taken"] = [];
  let left = delta;
  for (const grant of grants) {
    if (left === BigInt(0)) break;
    const taken = left < grant.remainingMicros ? left : grant.remainingMicros;
    await tx
      .update(tables.creditGrant)
      .set({ remainingMicros: sql`${tables.creditGrant.remainingMicros} - ${taken}` })
      .where(eq(tables.creditGrant.id, grant.id))
      .returning()
      .then(([row]) => requireRow(row));
    paid.push({ id: grant.id, micros: taken });
    left -= taken;
  }
  return { before, after: before - (delta - left), requested: delta, costDeltaMicros, taken: paid };
}
