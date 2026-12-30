import cuid from "cuid";
import * as tables from "./schema";
import { db as database, requireRow, transaction, type Database } from "./client";
import { USAGE_ALERT_PREFIX } from "./deletion";
import { eq, inArray, sql, type SQL } from "drizzle-orm";
type CreditGrant = typeof tables.creditGrant.$inferSelect;

import { readStarterHourlyCapMicros, readStarterStages, STARTER_SOURCES, STARTER_STAGES, type StarterSource, type StarterStage } from "./credits";
import { APPLE_RELAY_DOMAINS, starterSubjectHashes } from "./starter-claim";
import { PLACEHOLDER_EMAIL_DOMAINS } from "./placeholder-email";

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

const paidSubscription = (orgId: SQL) => sql`EXISTS (SELECT 1 FROM subscription s WHERE s."referenceId" = ${orgId}
  AND s."stripeSubscriptionId" IS NOT NULL AND s.status IN ('active', 'past_due'))`;

/** A purchase unlocks model choice even after those credits expire or are spent. */
export async function isPaidOrganization(organizationId: string, db: Database = database): Promise<boolean> {
  const [row] = await db.execute<{ paid: boolean }>(sql`
    SELECT ${paidSubscription(sql`${organizationId}`)} OR EXISTS (
      SELECT 1 FROM credit_grant WHERE "organizationId" = ${organizationId}
        AND source IN ('subscription', 'top_up', 'auto_top_up')
    ) AS paid
  `, "objects");
  return row!.paid;
}

/** Neither made up by Waka nor by Apple: one person's own address and their hidden one are not two teammates. */
const realEmail = sql.join([...PLACEHOLDER_EMAIL_DOMAINS, ...APPLE_RELAY_DOMAINS].map(domain => sql`u.email NOT ILIKE ${"%@" + domain}`), sql` AND `);
const STARTER_CONDITIONS = {
  signup: sql`true`,
  team: sql`(SELECT count(*) FROM member m JOIN "user" u ON u.id = m."userId"
    WHERE m."organizationId" = o.id AND u."emailVerified" AND ${realEmail}) > 1
    OR ${paidSubscription(sql`o.id`)}`,
};
/**
 * What unlocks the other stages: the team's connected Slack workspace or Microsoft Teams organization, and its members'
 * linked WhatsApp, Telegram and iMessage accounts. Each unlocks a stage once (`starter_credit_claim`). Without that, one
 * workspace moved from team to team would bring each new team the same credits.
 */
const STARTER_PROOFS = {
  // Keep the historical grant source and unique index. Connecting both earns the same stage once.
  slack: sql`ARRAY(SELECT 'slack:' || s."slackTeamId" FROM slack_connection s WHERE s."organizationId" = o.id
    UNION SELECT 'teams:' || t."teamsTenantId" FROM teams_connection t WHERE t."organizationId" = o.id)`,
  chat_app: sql`ARRAY(SELECT 'whatsapp:' || w."waUserId" FROM member m JOIN whatsapp_binding w ON w."memberId" = m.id
      WHERE m."organizationId" = o.id AND w."waUserId" IS NOT NULL
    UNION SELECT 'telegram:' || t."telegramUserId" FROM member m JOIN telegram_binding t ON t."memberId" = m.id
      WHERE m."organizationId" = o.id AND t."telegramUserId" IS NOT NULL
    UNION SELECT 'imessage:' || i.handle FROM member m JOIN imessage_binding i ON i."memberId" = m.id
      WHERE m."organizationId" = o.id AND i.handle IS NOT NULL)`,
};
// Stage names are fixed identifiers from STARTER_STAGE_CONFIG, so they can name the result columns.
const STARTER_DUE = sql.join(Object.entries({ ...STARTER_CONDITIONS, ...STARTER_PROOFS })
  .map(([stage, value]) => sql`(${value}) AS ${sql.raw(`"${stage}"`)}`), sql`, `);

type StarterOffer = {
  /** What the team has received of the offer so far. */
  grantedMicros: bigint;
  /** Each stage with its amount (capped so the stages never add up to more than the configured total) and whether its grant exists. */
  stages: { stage: StarterStage; amountMicros: bigint; unlocked: boolean }[];
};

type StarterState = {
  eligible: boolean;
  granted: StarterSource[];
  grantedMicros: bigint;
  signup: boolean;
  team: boolean;
  /** `slack:T123`, `telegram:42` and so on: what the team has connected towards these stages. */
  slack: string[];
  chat_app: string[];
};

/** Read what a team has been granted of its starter offer and which stages' unlock conditions hold now. */
async function readStarterState(organizationId: string, db: Database): Promise<StarterState | undefined> {
  const [row] = await db.execute<StarterState>(sql`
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
  return row && { ...row, grantedMicros: BigInt(row.grantedMicros) };
}

/** The claim to store for the first of a team's workspaces or chat accounts that has not unlocked a stage before. */
async function newStarterClaim(proofs: string[], db: Database): Promise<string | undefined> {
  const claim = tables.starterCreditClaim;
  const hashes = proofs.map((proof) => starterSubjectHashes([proof]));
  const stored = await db.select().from(claim).where(inArray(claim.identityHash, hashes.flatMap(({ lookupHashes }) => lookupHashes)));
  const claimed = new Set(stored.map(({ identityHash }) => identityHash));
  return hashes.find(({ lookupHashes }) => !lookupHashes.some((hash) => claimed.has(hash)))?.primaryHashes[0];
}

/**
 * The team's starter stages in order, each capped by what is left of the configured total. A team whose earlier grant
 * already covers the total (such as a one-time grant from before stages existed) gets nothing more, and neither does a stage
 * whose workspace or chat accounts have all unlocked it before. `claim` goes with the grant of a stage that needs one.
 */
async function starterStages(state: StarterState, amounts: Record<StarterStage, bigint>, db: Database) {
  let left = STARTER_STAGES.reduce((sum, stage) => sum + amounts[stage], BigInt(0)) - state.grantedMicros;
  const stages = [];
  for (const stage of STARTER_STAGES) {
    const unlocked = state.granted.includes(STARTER_SOURCES[stage]);
    let amountMicros = unlocked || left <= BigInt(0) ? BigInt(0) : amounts[stage] < left ? amounts[stage] : left;
    const held = state[stage], proofs = Array.isArray(held) ? held : null;
    const claim = proofs?.length && amountMicros > BigInt(0) ? await newStarterClaim(proofs, db) : undefined;
    if (proofs?.length && !claim) amountMicros = BigInt(0);
    left -= amountMicros;
    stages.push({ stage, amountMicros, unlocked, due: proofs ? proofs.length > 0 : held === true, claim });
  }
  return stages;
}

/**
 * Serialize checks and writes against the site-wide rolling 1-hour starter-credit cap.
 * Acquire after per-user/claim/IP locks (never acquire those locks inside a cap lock).
 */
export async function lockStarterHourlyCap(tx: Database): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('waka:starter-hourly-cap', 0))`);
}

/**
 * Whether site-wide starter-credit issuance (or eligible new teams created in the last hour) has reached the
 * configured rolling 1-hour cap. Returns false when no cap is configured (`null`).
 */
export async function starterHourlyCapReached(
  capMicros: bigint | null = readStarterHourlyCapMicros(),
  db: Database = database,
  amounts: Record<StarterStage, bigint> = readStarterStages(),
): Promise<boolean> {
  if (capMicros === null) return false;
  const [row] = await db.execute<{ granted: string; eligible_orgs: string }>(sql`
    SELECT
      COALESCE((
        SELECT SUM("amountMicros") FROM credit_grant
        WHERE source IN (${STARTER_SOURCE_LIST}) AND "createdAt" >= now() - interval '1 hour'
      ), 0)::bigint AS granted,
      (
        SELECT COUNT(*) FROM organization
        WHERE "starterCreditsEligible" = true AND "createdAt" >= now() - interval '1 hour'
      )::bigint AS eligible_orgs
  `, "objects");
  const granted = BigInt(row?.granted ?? "0");
  if (amounts.signup > BigInt(0)) {
    if (granted + amounts.signup > capMicros) return true;
    const nextCommitted = (BigInt(row?.eligible_orgs ?? "0") + BigInt(1)) * amounts.signup;
    return nextCommitted > capMicros;
  }
  return granted >= capMicros;
}

/**
 * Issue every starter stage the team has unlocked and not yet received: the signup stage at once, the others when
 * their condition holds. Runs on each member turn, Billing request and setup progress read; a stage is one grant, made once (the unique
 * indexes absorb concurrent calls).
 */
export async function ensureStarterCredits(
  organizationId: string,
  amounts = readStarterStages(),
  onGranted?: (stage: StarterStage, micros: bigint) => void,
  onCapReached?: (stage: StarterStage, capMicros: bigint) => void,
): Promise<void> {
  const state = await readStarterState(organizationId, database);
  if (!state?.eligible) return;
  const hourlyCap = readStarterHourlyCapMicros();
  for (const { stage, amountMicros, due, claim } of await starterStages(state, amounts, database)) {
    if (!due || amountMicros <= BigInt(0)) continue;
    const outcome = await transaction(async (tx): Promise<"granted" | "skipped" | "capped"> => {
      if (hourlyCap !== null) {
        await lockStarterHourlyCap(tx);
        const [recent] = await tx.execute<{ total: string }>(sql`
          SELECT COALESCE(SUM("amountMicros"), 0)::bigint AS total
          FROM credit_grant
          WHERE source IN (${STARTER_SOURCE_LIST}) AND "createdAt" >= now() - interval '1 hour'
        `, "objects");
        if (BigInt(recent?.total ?? "0") + amountMicros > hourlyCap) return "capped";
      }
      // The grant comes first, so a concurrent call of this team that gets none uses up no workspace or account.
      const [grant] = await tx.execute<{ id: string }>(sql`
        INSERT INTO credit_grant (id, "organizationId", source, "amountMicros", "remainingMicros")
        VALUES (${cuid()}, ${organizationId}, ${STARTER_SOURCES[stage]}, ${amountMicros}, ${amountMicros})
        ON CONFLICT DO NOTHING RETURNING id
      `, "objects");
      if (!grant) return "skipped";
      if (!claim) return "granted";
      const claimed = await tx.insert(tables.starterCreditClaim).values({ identityHash: claim }).onConflictDoNothing().returning();
      // Another team claimed it a moment ago: take the grant back before anyone can see it.
      if (!claimed.length) {
        await tx.delete(tables.creditGrant).where(eq(tables.creditGrant.id, grant.id));
        return "skipped";
      }
      return "granted";
    });
    if (outcome === "capped") {
      onCapReached?.(stage, hourlyCap!);
      break;
    }
    if (outcome === "granted") onGranted?.(stage, amountMicros);
  }
}

/** The team's starter offer for the Billing page, or null when the team is not eligible for one. */
export async function readStarterOffer(organizationId: string, amounts = readStarterStages(), db: Database = database): Promise<StarterOffer | null> {
  const state = await readStarterState(organizationId, db);
  if (!state?.eligible) return null;
  return {
    grantedMicros: state.grantedMicros,
    stages: (await starterStages(state, amounts, db)).map(({ stage, amountMicros, unlocked }) => ({ stage, amountMicros, unlocked })),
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

/**
 * Credits were taken back, which is not spending: the next charge measures the 70% and 90% alerts from the balance it
 * finds. Call it after changing the grant, in the same transaction, so it locks in the same order as a charge.
 */
export async function restartUsageAlerts(organizationId: string, db: Database) {
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value)
    VALUES (${USAGE_ALERT_PREFIX}, ${organizationId + ":balance"}, ${JSON.stringify({ granted: "", micros: "0", level: 0 })})
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
  `);
}

export async function revokePlatformCredits(id: string) {
  return transaction(async (tx) => {
    const [grant] = await tx.execute<CreditGrant & { revokedMicros: bigint }>(sql`
      WITH active AS (
        SELECT id, "remainingMicros" FROM credit_grant
        WHERE id = ${id} AND source IN ('early_access', 'manual', 'top_up', 'auto_top_up') AND ${ACTIVE_AT_WRITE} FOR UPDATE
      )
      UPDATE credit_grant g SET "expiresAt" = clock_timestamp(),
        "remainingMicros" = CASE WHEN g.source IN ('top_up', 'auto_top_up') THEN 0 ELSE active."remainingMicros" END
      FROM active WHERE g.id = active.id
      RETURNING g.*, active."remainingMicros" AS "revokedMicros"
    `, "objects");
    if (grant) await restartUsageAlerts(grant.organizationId, tx);
    return grant;
  });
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
  source: StarterSource | "early_access" | "manual" | "subscription" | TopUpSource;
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
 * so far.
 */
export async function readCreditPeriod(organizationId: string, db: Database = database) {
  // One query at a time: `db` can be a transaction, which has a single connection.
  const subscription = await db.execute<PeriodGrant>(sql`
    WITH current_period AS (
      SELECT "periodStart", "periodEnd" FROM subscription
      WHERE "referenceId" = ${organizationId} AND "stripeSubscriptionId" IS NOT NULL
        AND status NOT IN ('canceled', 'incomplete', 'incomplete_expired')
      ORDER BY "createdAt" DESC LIMIT 1
    ), active_plan_grants AS (
      SELECT id, "amountMicros", "remainingMicros", "createdAt", "expiresAt" FROM credit_grant
      WHERE "organizationId" = ${organizationId} AND source = 'subscription' AND "expiresAt" > now()
    )
    SELECT credit.id, credit."amountMicros", credit."remainingMicros"
    FROM active_plan_grants credit
    LEFT JOIN current_period period ON true
    WHERE CASE WHEN period."periodStart" IS NOT NULL AND period."periodEnd" IS NOT NULL
      THEN credit."createdAt" >= (period."periodStart" AT TIME ZONE 'UTC')
        AND credit."createdAt" < (period."periodEnd" AT TIME ZONE 'UTC')
      ELSE credit."expiresAt" = (SELECT "expiresAt" FROM active_plan_grants ORDER BY "createdAt" DESC, id DESC LIMIT 1)
    END
  `, "objects");
  const grants: PeriodGrant[] = subscription.length ? subscription : await db.execute<PeriodGrant>(sql`
    SELECT id, "amountMicros", "remainingMicros" FROM credit_grant
    WHERE "organizationId" = ${organizationId} AND source IN (${STARTER_SOURCE_LIST})
  `, "objects");
  const total = (field: "amountMicros" | "remainingMicros") => grants.reduce((sum, grant) => sum + grant[field], BigInt(0));
  return {
    subscriptionGrantIds: new Set(subscription.map(({ id }) => id)),
    amountMicros: total("amountMicros"),
    remainingMicros: total("remainingMicros"),
  };
}

export type CreditDeduction = {
  before: bigint; after: bigint; requested: bigint; costDeltaMicros: number;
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
    left -= taken;
  }
  return { before, after: before - (delta - left), requested: delta, costDeltaMicros };
}
