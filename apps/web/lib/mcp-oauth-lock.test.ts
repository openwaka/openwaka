import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { db, sealMcpOAuth, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";

import { mcpServerPath, mcpServersByReadiness } from "./mcp-oauth-lock";

test("reconnect points to the page where the owner can sign in", () => {
  assert.equal(mcpServerPath("orders", "store"), "/connector?plugin=store");
  assert.equal(mcpServerPath("orders", null), "/connector/mcp/orders");
});

const NOW = Date.now();
const grant = (tokens: object) => sealMcpOAuth({
  grant: { authorizationServer: "https://auth.example.test", client: { client_id: "waka" }, tokens: { accessToken: "token", tokenType: "Bearer", ...tokens } },
});

test("a sign-in that ran out is reported to the team's admins once, with the server's page", async (t) => {
  t.mock.property(process, "env", { ...process.env, CHANNEL_SECRET_KEY: "mcp-oauth-lock-tests-only", RESEND_API_KEY: "re_test", RESEND_EMAIL_DOMAIN: "example.test", BETTER_AUTH_URL: "https://waka.example" });
  const sent: Array<{ to: string; subject: string; link?: string }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.match(String(url), /resend/);
    const body = JSON.parse(String(init.body));
    sent.push({ to: body.to[0], subject: body.subject, link: body.text.match(/https:\S+/)?.[0] });
    return Response.json({ id: "email" });
  });
  const orgId = randomUUID();
  const [adminId, memberId] = [randomUUID(), randomUUID()];
  await db.insert(tables.organization).values({ id: orgId, name: "Tea", slug: orgId });
  await db.insert(tables.user).values([adminId, memberId].map(id => ({ id, name: id, email: `${id}@example.org`, emailVerified: true, locale: "en" })));
  await db.insert(tables.member).values([
    { id: randomUUID(), organizationId: orgId, userId: adminId, role: "admin" },
    { id: randomUUID(), organizationId: orgId, userId: memberId, role: "member" },
  ]);
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(inArray(tables.user.id, [adminId, memberId]));
  });
  const add = async (name: string, oauthCiphertext: string | null) => (await db.insert(tables.mcpServer).values({
    organizationId: orgId, name, url: `https://mcp.example.test/${name}`, enabled: true, oauthCiphertext,
  }).returning({ id: tables.mcpServer.id }))[0]!.id;
  await add("open", null);
  await add("fresh", grant({ expiresAt: NOW + 3_600_000 }));
  await add("refreshable", grant({ expiresAt: NOW - 1, refreshToken: "refresh" }));
  // Added but never signed in to: nothing was lost, so nobody is emailed.
  await add("new", sealMcpOAuth({}));
  const orders = await add("orders", grant({ expiresAt: NOW - 1 }));

  for (let turn = 0; turn < 2; turn++) {
    const { ready, waiting } = await mcpServersByReadiness(orgId);
    assert.deepEqual(ready.map(({ name }) => name).sort(), ["fresh", "open", "refreshable"]);
    assert.deepEqual(waiting.map(({ name }) => name).sort(), ["new", "orders"]);
  }
  assert.deepEqual(sent, [{
    to: `${adminId}@example.org`, subject: "Sign in to orders again in Setall", link: `https://waka.example/connector/mcp/${orders}?org=${orgId}`,
  }]);
});
