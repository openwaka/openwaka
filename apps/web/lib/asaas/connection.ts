import { BUILT_IN_API_PREFIX, db, openChannelSecret, sealChannelSecret, tables } from "@waka/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { ASAAS_ENVIRONMENTS, asaasRequest, AsaasError, type AsaasAccess, type AsaasEnvironment } from "./client";
import { receivingAccount } from "./payments";
import { brlDecimal, DEFAULT_MAX_CENTS, parseBrl } from "./money";

/**
 * One row of custom_api per team, with a reserved slug. Every custom API reader skips that slug, the row is disabled, and
 * the sealed value has a shape that custom API requests refuse. So nothing but this file can use the key.
 */
const api = tables.customApi;
const SLUG = BUILT_IN_API_PREFIX + "asaas";
const ofTeam = (organizationId: string) => and(eq(api.organizationId, organizationId), eq(api.slug, SLUG));

const sealedKey = z.object({ asaasKey: z.string() }).strict();
const environmentSchema = z.enum(["sandbox", "production"]);

export type AsaasConnection = {
  organizationId: string;
  environment: AsaasEnvironment;
  /** The account's name when the key was saved, for the console. Cards read it from Asaas. */
  account: string;
  /** The most one charge may ask for, in cents. There is always a limit. */
  maxCents: number;
  /** No admin has set a limit, so the default applies. */
  defaultMax: boolean;
  /** Changes with the key, the environment and the limit, so an open approval card cannot outlive them. */
  version: string;
};

function view(row: typeof api.$inferSelect): AsaasConnection | null {
  const environment = environmentSchema.safeParse(row.authMeta.environment).data;
  if (!environment || !row.credentialsSealed) return null;
  const max = parseBrl(row.authMeta.maxCharge ?? "");
  return {
    organizationId: row.organizationId, environment, account: row.authMeta.account ?? "",
    maxCents: max ?? DEFAULT_MAX_CENTS, defaultMax: max === null, version: `${row.id}:${row.updatedAt.getTime()}`,
  };
}

const read = (organizationId: string) => db.query.customApi.findFirst({ where: { organizationId, slug: SLUG } });

export async function asaasConnection(organizationId: string): Promise<AsaasConnection | null> {
  const row = await read(organizationId);
  return row ? view(row) : null;
}

/** The connection with its key, for one call to Asaas. */
export async function openAsaas(organizationId: string): Promise<{ connection: AsaasConnection; access: AsaasAccess } | null> {
  const row = await read(organizationId);
  const connection = row && view(row);
  if (!connection) return null;
  const { asaasKey } = sealedKey.parse(JSON.parse(openChannelSecret(row.credentialsSealed!)));
  return { connection, access: { environment: connection.environment, key: asaasKey } };
}

export type KeyProblem = "asaas_wrong_environment" | "asaas_invalid_key" | "asaas_missing_permission" | "asaas_key_too_broad" | "asaas_access_denied" | "asaas_unavailable";

const any = z.unknown();
/** Lists that only a key with a right to move money out, or one without any restriction, can read. */
const MONEY_OUT = ["/transfers", "/pix/transactions", "/bill", "/mobilePhoneRecharges"];

/** Reads only. Asaas has no call that lists what a key may do, so the ones that must fail are tried too. */
export async function checkAsaasKey(access: AsaasAccess, signal?: AbortSignal): Promise<{ account: string } | { problem: KeyProblem }> {
  const { keyPrefix } = ASAAS_ENVIRONMENTS[access.environment];
  if (!access.key.startsWith(keyPrefix)) {
    const other = Object.values(ASAAS_ENVIRONMENTS).some(item => access.key.startsWith(item.keyPrefix));
    return { problem: other ? "asaas_wrong_environment" : "asaas_invalid_key" };
  }
  try {
    const { name } = await receivingAccount(access, signal);
    await asaasRequest(access, any, { path: "/customers", query: { limit: 1 }, signal });
    await asaasRequest(access, any, { path: "/payments", query: { limit: 1 }, signal });
    for (const path of MONEY_OUT) {
      const refused = await asaasRequest(access, any, { path, query: { limit: 1 }, signal }).then(() => false, error => {
        if (error instanceof AsaasError && error.httpStatus === 403) return true;
        throw error;
      });
      if (!refused) return { problem: "asaas_key_too_broad" };
    }
    return { account: name.slice(0, 120) };
  } catch (error) {
    if (!(error instanceof AsaasError)) throw error;
    if (error.code === "invalid_environment") return { problem: "asaas_wrong_environment" };
    if (error.httpStatus === 401) return { problem: "asaas_invalid_key" };
    if (error.httpStatus === 403) return { problem: error.code === "insufficient_permission" ? "asaas_missing_permission" : "asaas_access_denied" };
    return { problem: "asaas_unavailable" };
  }
}

const limitMeta = (maxCents: number | null) => maxCents === null ? undefined : brlDecimal(maxCents);

/** Saves a checked key. A new key for the same team replaces the old one. */
export async function saveAsaas(actor: { organizationId: string; userId: string }, input: AsaasAccess & { account: string; maxCents: number | null }) {
  const maxCharge = limitMeta(input.maxCents);
  const values = {
    baseUrl: ASAAS_ENVIRONMENTS[input.environment].url, createdByUserId: actor.userId,
    authMeta: { environment: input.environment, account: input.account, ...(maxCharge && { maxCharge }) },
    credentialsSealed: sealChannelSecret(JSON.stringify({ asaasKey: input.key })),
  };
  const [row] = await db.insert(api).values({
    ...values, organizationId: actor.organizationId, slug: SLUG, name: `${SLUG}:${actor.organizationId}`,
    authType: "api_key_header", allowedMethods: ["GET"], enabled: false,
  }).onConflictDoUpdate({ target: [api.organizationId, api.slug], set: { ...values, updatedAt: new Date() } }).returning();
  return view(row!)!;
}

/** Null goes back to the default limit. */
export async function setAsaasLimit(organizationId: string, maxCents: number | null) {
  const maxCharge = limitMeta(maxCents);
  const [row] = await db.update(api).set({
    authMeta: maxCharge ? sql`${api.authMeta} || ${JSON.stringify({ maxCharge })}::jsonb` : sql`${api.authMeta} - 'maxCharge'`,
  }).where(ofTeam(organizationId)).returning();
  return row ? view(row) : null;
}

/** Deletes the key. Charges that already exist stay in Asaas. */
export async function removeAsaas(organizationId: string) {
  const rows = await db.delete(api).where(ofTeam(organizationId)).returning({ id: api.id });
  return rows.length > 0;
}
