import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { after, test } from "node:test";
import { db, siteDatabase, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestOrg } from "@waka/db/testing";
import { testSite } from "./site-fixture";
import { siteOtpResponse } from "./site-otp";

after(() => db.$client.end());

test("only a fresh production-branch OTP for a current member sends once, with safe retries and limits", async t => {
  const org = await makeTestOrg(), user = randomUUID();
  t.after(async () => { await dropTestOrgs([org]); await dropTestUsers([user]); });
  const email = user + "@example.org";
  await db.insert(tables.user).values({ id: user, email, emailVerified: true, name: "Member" });
  await db.insert(tables.member).values({ id: user, organizationId: org, userId: user, role: "member" });
  const { publish, uri } = await testSite(t, org, user);
  const { doc } = await publish(), { doc: other } = await publish();
  const client = randomUUID() + "@example.org";
  await siteDatabase(uri).sync(null, [{ email: client, account: "test" }]);
  process.env.RESEND_API_KEY = "fake";
  process.env.RESEND_EMAIL_DOMAIN = "mail.example.org";
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const kid: string = randomUUID();
  const jwk = { ...publicKey.export({ format: "jwk" }), kid };
  const sent: { from: string; to: string[]; subject: string; html: string }[] = [];
  const keys: string[] = [];
  let fail = true, lookups = 0;
  const hosted = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target === "https://auth.example/.well-known/jwks.json") { lookups++; return Response.json({ keys: [jwk] }); }
    if (target.startsWith("https://console.neon.tech/")) { lookups++; return hosted(url, init); }
    assert.equal(target, "https://api.resend.com/emails");
    keys.push(new Headers(init?.headers).get("Idempotency-Key")!);
    if (fail) return new Response(null, { status: 500 });
    sent.push(JSON.parse(String(init?.body)));
    return Response.json({ id: randomUUID() });
  };
  const logs = t.mock.method(console, "error", () => {});
  const code = "045671";
  const send = async ({ endpoint = "auth", id = randomUUID(), time = Date.now(), recipient = client, tamper = false, site = doc.id, key = kid } = {}) => {
    const raw = JSON.stringify({ event_type: "send.otp", event_id: id, timestamp: new Date(time).toISOString(),
      user: { email: recipient }, context: { endpoint_id: endpoint, project_name: "Untrusted" },
      event_data: { otp_type: "sign-in", otp_code: code, expires_at: new Date(time + 600_000).toISOString() } });
    const header = Buffer.from(JSON.stringify({ alg: "EdDSA", kid: key })).toString("base64url");
    const payload = Buffer.from(time + "." + Buffer.from(raw).toString("base64url")).toString("base64url");
    const signature = sign(null, Buffer.from(header + "." + payload), privateKey).toString("base64url");
    const request = new Request("https://app.example.org/api/sites/" + site + "/otp", { method: "POST",
      body: tamper ? raw + " " : raw, headers: {
        "Neon-Better-Auth-Signature": header + ".." + signature,
        "Neon-Better-Auth-Signature-Kid": key, "Neon-Better-Auth-Timestamp": String(time),
        "Neon-Better-Auth-Event-Id": id, "Neon-Better-Auth-Event-Type": "send.otp",
      } });
    return (await siteOtpResponse(request, site)).status;
  };
  assert.deepEqual(await Promise.all([send({ tamper: true }), send({ tamper: true })]), [401, 401]);
  assert.equal(lookups, 5, "one lookup serves concurrent requests");
  assert.equal(await send({ tamper: true }), 401);
  assert.equal(await send({ key: "unknown" }), 401);
  assert.equal(await send({ endpoint: "preview" }), 401);
  assert.equal(await send({ time: Date.now() - 301_000 }), 401);
  assert.equal(await send({ time: Date.now() + 301_000 }), 401);
  assert.equal(lookups, 5, "requests without a valid signature reuse it");
  assert.equal(await send({ recipient: "uninvited@example.org" }), 403);
  assert.equal(keys.length, 0);
  const id = randomUUID();
  assert.equal(await send({ id }), 503);
  assert.ok(logs.mock.callCount());
  assert.ok(!JSON.stringify(logs.mock.calls).includes(code) && !JSON.stringify(logs.mock.calls).includes(client));
  fail = false;
  assert.deepEqual(await Promise.all([send({ id }), send({ id })]), [200, 200]);
  assert.equal(await send({ id }), 200);
  assert.deepEqual(keys, Array(2).fill(`site-otp/${doc.id}/${id}`));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].from, "Setall <noreply@mail.example.org>");
  assert.deepEqual(sent[0].to, [client]);
  assert.ok(sent[0].subject.includes(doc.title) && sent[0].html.includes(code));
  for (let i = 0; i < 4; i++) assert.equal(await send(), 200);
  assert.equal(await send(), 429);
  assert.equal(await send({ recipient: email }), 200);
  assert.equal(await send({ site: other.id }), 200, "another Site has its own limit");
  assert.equal(sent.length, 7);

  const now = Date.now();
  lookups = 0;
  t.mock.method(Date, "now", () => now + 31_000);
  assert.equal(await send({ key: "rotated" }), 401);
  assert.equal(lookups, 5, "an unknown key looks again after 30 seconds");
  assert.equal(await send({ key: "rotated" }), 401);
  assert.equal(lookups, 5);
});
