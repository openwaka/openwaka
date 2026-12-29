import assert from "node:assert/strict";
import { after, test } from "node:test";
import { db, DocDataFailure, filterDocRowsForAccount, isDocDataSelection, saveDocDataSources, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import { signSiteDataBody, siteDataResponse, siteDataSecret } from "./site-data-api";

after(() => db.$client.end());

test("DocDataSelection validates accountField inside fields and filterDocRowsForAccount defaults to deny", () => {
  assert.equal(isDocDataSelection({ rows: "items", fields: ["client", "spend"], accountField: "client" }), true);
  assert.equal(isDocDataSelection({ rows: "items", fields: ["spend"], accountField: "client" }), false, "accountField must be listed in fields");
  assert.equal(isDocDataSelection({ rows: "items", fields: ["client"], accountField: "__proto__.x" }), false);

  const rows = [
    { client: "Studio A", spend: 120 },
    { client: "Studio B", spend: 340 },
    { client: null, spend: 99 },
  ];
  assert.deepEqual(filterDocRowsForAccount(rows, "client", "Studio A"), [{ client: "Studio A", spend: 120 }]);
  assert.deepEqual(filterDocRowsForAccount(rows, "client", "Studio B"), [{ client: "Studio B", spend: 340 }]);
  assert.deepEqual(filterDocRowsForAccount(rows, undefined, "Studio A"), [], "omitted accountField defaults to deny for clients");
  assert.deepEqual(filterDocRowsForAccount(rows, "client", null), []);
});

test("POST /api/sites/[docId]/data enforces HMAC auth, isolates client rows server-side and handles stale/disconnected accounts without error", async t => {
  const orgId = await makeTestOrg();
  const userId = await makeTestUser();
  await makeTestMember(orgId, userId);
  const member = (await db.query.member.findFirst({ where: { organizationId: orgId, userId } }))!;
  const [api] = await db.insert(tables.customApi).values({
    organizationId: orgId,
    name: "AdMetrics",
    slug: "admetrics",
    baseUrl: "https://metrics.example.com",
    allowedMethods: ["GET"],
    authType: "bearer",
    authMeta: {},
    enabled: true,
    credentialsSealed: "sealed",
  }).returning();
  const [siteDoc] = await db.insert(tables.doc).values({
    organizationId: orgId,
    title: "Client Portal",
    visibility: "team",
    createdByUserId: userId,
  }).returning();
  const [version] = await db.insert(tables.docVersion).values({
    docId: siteDoc!.id,
    number: 1,
    sourceFormat: "app",
    size: 100,
    sha256: "a".repeat(64),
    sourceSha256: "a".repeat(64),
    createdByUserId: userId,
  }).returning();

  t.after(async () => {
    await dropTestOrgs([orgId]);
    await dropTestUsers([userId]);
  });

  await db.transaction(tx => saveDocDataSources(tx, version!.id, [
    {
      name: "ad_spend",
      memberId: member.id,
      connectionId: null,
      customApiId: api!.id,
      mcpServerId: null,
      operation: "/spend",
      input: {},
      selection: { rows: "", fields: ["account", "spend"], accountField: "account" },
      refreshMinutes: 60,
    },
    {
      name: "internal_kpi",
      memberId: member.id,
      connectionId: null,
      customApiId: api!.id,
      mcpServerId: null,
      operation: "/kpi",
      input: {},
      selection: { rows: "", fields: ["metric", "value"] },
      refreshMinutes: 60,
    },
  ]));

  const env = { ...process.env, BETTER_AUTH_SECRET: "test-site-data-secret-32chars-minimum" };
  const secret = siteDataSecret(siteDoc!.id, env)!;
  let now = Date.now() + 60_000;
  const firstFetchIso = new Date(now).toISOString();
  let failUpstream = false;

  const call = (payload: unknown, { ts = String(now), sig }: { ts?: string; sig?: string } = {}) => {
    const raw = JSON.stringify(payload);
    const signature = sig ?? signSiteDataBody(secret, ts, raw);
    return siteDataResponse(
      new Request("https://openwaka.com/api/sites/" + siteDoc!.id + "/data", {
        method: "POST",
        headers: { "content-type": "application/json", "x-waka-timestamp": ts, "x-waka-signature": signature },
        body: raw,
      }),
      siteDoc!.id,
      {
        env,
        now: () => now,
        read: async (_access, source) => {
          if (failUpstream) throw new DocDataFailure("unavailable");
          if (source.name === "ad_spend") {
            return {
              rows: [
                { account: "Studio A", spend: 420 },
                { account: "Studio B", spend: 880 },
              ],
              data: JSON.stringify([
                { account: "Studio A", spend: 420 },
                { account: "Studio B", spend: 880 },
              ]),
              missing: [],
            };
          }
          return {
            rows: [{ metric: "margin", value: 42 }],
            data: JSON.stringify([{ metric: "margin", value: 42 }]),
            missing: [],
          };
        },
      },
    );
  };

  // Unauthorized requests rejected
  assert.equal((await call({ role: "team" }, { sig: "sha256=bad" })).status, 401);
  assert.equal((await call({ role: "team" }, { ts: String(now - 6 * 60_000) })).status, 401);

  // Team sees all rows across scoped and unscoped sources
  const teamRes = await call({ role: "team", names: ["ad_spend", "internal_kpi"] });
  assert.equal(teamRes.status, 200);
  const teamJson = await teamRes.json();
  assert.deepEqual(teamJson.sources.ad_spend.rows, [
    { account: "Studio A", spend: 420 },
    { account: "Studio B", spend: 880 },
  ]);
  assert.equal(teamJson.sources.ad_spend.stale, false);
  assert.equal(teamJson.sources.ad_spend.stopped, false);
  assert.deepEqual(teamJson.sources.internal_kpi.rows, [{ metric: "margin", value: 42 }]);

  // Client A sees ONLY Studio A rows on ad_spend, and ZERO rows on unscoped internal_kpi
  const clientARes = await call({ role: "client", account: "Studio A", names: ["ad_spend", "internal_kpi"] });
  assert.equal(clientARes.status, 200);
  const clientAJson = await clientARes.json();
  assert.deepEqual(clientAJson.sources.ad_spend.rows, [{ account: "Studio A", spend: 420 }]);
  assert.deepEqual(clientAJson.sources.internal_kpi.rows, []);

  // Client B sees ONLY Studio B rows
  const clientBRes = await call({ role: "client", account: "Studio B", names: ["ad_spend"] });
  assert.deepEqual((await clientBRes.json()).sources.ad_spend.rows, [{ account: "Studio B", spend: 880 }]);

  // Refresh fails after TTL -> cached rows remain with updatedAt & stale=true, stopped=false
  now += 61 * 60_000;
  failUpstream = true;
  const staleRes = await call({ role: "client", account: "Studio A", names: ["ad_spend"] });
  assert.equal(staleRes.status, 200);
  const staleJson = await staleRes.json();
  assert.deepEqual(staleJson.sources.ad_spend.rows, [{ account: "Studio A", spend: 420 }]);
  assert.equal(staleJson.sources.ad_spend.updatedAt, firstFetchIso);
  assert.equal(staleJson.sources.ad_spend.stale, true);
  assert.equal(staleJson.sources.ad_spend.stopped, false);

  // Disconnecting/deleting the account returns stopped=true without throwing
  await db.delete(tables.customApi).where(eq(tables.customApi.id, api!.id));
  const stoppedRes = await call({ role: "client", account: "Studio A", names: ["ad_spend"] });
  assert.equal(stoppedRes.status, 200);
  assert.deepEqual((await stoppedRes.json()).sources.ad_spend, {
    rows: [],
    updatedAt: null,
    stale: true,
    stopped: true,
  });
});
