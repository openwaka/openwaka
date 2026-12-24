import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";

import { createMigratedDatabase, dropDatabase, localDatabaseUrl } from "../local-db.mjs";
import { startFakeConnector } from "./fake-connector.mjs";

/** Eve calls this before launching its local server and calls close after stopping it. */
export async function startMemberEvals({ slack = false } = {}) {
  const url = localDatabaseUrl(process.env.DATABASE_URL, `waka_test_eval_${randomUUID().replaceAll("-", "")}`);
  const blobs = await mkdtemp(join(tmpdir(), "waka-eval-"));
  const pool = new pg.Pool({ connectionString: url });
  // pool.end() resolves before its connections are closed, so dropping the database can still cut one off.
  pool.on("error", (error) => console.warn("[evals] Pool connection closed:", error.message));
  let connector;
  async function close() {
    try {
      await connector?.close();
      await pool.end();
      await dropDatabase(url);
    } finally {
      await rm(blobs, { recursive: true, force: true });
    }
  }

  try {
    await createMigratedDatabase(url);
    connector = await startFakeConnector({ memberData: true, slack });
    Object.assign(process.env, connector.env, {
      DATABASE_URL: url, DATABASE_URL_UNPOOLED: url, WAKA_EVAL_TOKEN: randomUUID(),
      WAKA_LOCAL_BLOB_DIR: blobs, S3_BUCKET_NAME: "", WAKA_S3_BUCKET_NAME: "", WAKA_BILLING: "0",
      // Live AIsa data costs money, so a run keeps the key only when it asks for it. Waka's own per-turn limit still applies.
      AISA_API_KEY: process.env.WAKA_EVAL_AISA === "1" ? process.env.AISA_API_KEY ?? "" : "", WAKA_AGENT_TRACES_ENDPOINT: "",
    });
  } catch (error) {
    await close();
    throw error;
  }

  return {
    close, pool, connector, blobs,
    /**
     * Seed a distinct team, private member and accounts for every eval, including repeated cases.
     * @param {Record<string, string | null>} [services] Service to seed, mapped to its fault or null.
     * @param {{ name?: string, locale?: string | null }} [profile] The member's display name and stored language.
     */
    async member(services = {}, { name = "Eval Member", locale = null } = {}) {
      const orgId = randomUUID(), userId = randomUUID(), memberId = randomUUID();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query('INSERT INTO "user" (id, name, email, locale, "updatedAt") VALUES ($1, $2, $3, $4, now())',
          [userId, name, `${userId}@example.test`, locale]);
        await client.query("INSERT INTO organization (id, name, slug) VALUES ($1, $2, $1)", [orgId, "Eval Team"]);
        await client.query('INSERT INTO member (id, "organizationId", "userId", role) VALUES ($1, $2, $3, $4)', [memberId, orgId, userId, "member"]);
        for (const [service, fault] of Object.entries(services)) {
          const { providerConfigId, connectedAccountId } = connector.seedAccount(service, memberId, fault);
          await client.query(`INSERT INTO connection (id, "organizationId", provider, "ownerMemberId", "remoteUserId",
            "remoteProjectId", "providerConfigId", "connectedAccountId", "accountLabel", status, "updatedAt")
            VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $3, 'active', now())`,
            [randomUUID(), orgId, service, memberId, connector.env.OOMOL_PROJECT_ID, providerConfigId, connectedAccountId]);
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      return { headers: { "x-waka-eval-member": memberId }, calls: () => connector.executions.filter(call => call.userId === memberId) };
    },
  };
}
