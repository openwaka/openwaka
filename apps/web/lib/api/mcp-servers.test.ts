import { db, requireRow, tables } from "@waka/db";
import { inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { startFakeMcpServer, type FakeMcpServer } from "@waka/connector-client/testing";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { addMcpServer, authHeaders, authSummary, editMcpServer, listMcpServerViews, removeMcpServer, testMcpServer } from "./mcp-servers";
import type { OrgActor } from "./org-context";

/**
 * Page API for custom team MCP: members read and admins manage; credentials are write-only; testing runs a real MCP handshake.
 */

process.env.CHANNEL_SECRET_KEY ||= "web-mcp-servers-test-secret-32ch";
const orgId = randomUUID();
const otherOrg = randomUUID();
const admin = randomUUID();
const member = randomUUID();
const asAdmin: OrgActor = { organizationId: orgId, userId: admin, role: "admin" };
const asMember: OrgActor = { organizationId: orgId, userId: member, role: "member" };
const asOtherAdmin: OrgActor = { organizationId: otherOrg, userId: admin, role: "admin" };
let fake: FakeMcpServer;
let previousAllow: string | undefined;

before(async () => {
  previousAllow = process.env.WAKA_MCP_ALLOW_PRIVATE;
  process.env.WAKA_MCP_ALLOW_PRIVATE = "1";
  fake = await startFakeMcpServer({
    requireHeaders: { authorization: "Bearer tok-123" },
    tools: [{ name: "lookup", description: "Look up an order." }],
  });
  for (const [id, name] of [
    [admin, "Ada"],
    [member, "Mo"],
  ] as const) {
    await db.insert(tables.user).values({ id, name, email: `${id}@example.com` });
  }
  for (const id of [orgId, otherOrg]) {
    await db.insert(tables.organization).values({ id, name: id.slice(0, 8), slug: id });
  }
});

after(async () => {
  await db.delete(tables.organization).where(inArray(tables.organization.id, [orgId, otherOrg]));
  await db.delete(tables.user).where(inArray(tables.user.id, [admin, member]));
  await db.$client.end();
  await fake.close();
  if (previousAllow === undefined) delete process.env.WAKA_MCP_ALLOW_PRIVATE;
  else process.env.WAKA_MCP_ALLOW_PRIVATE = previousAllow;
});

describe("mcp server api", () => {
  it("turns the auth form into headers and summarizes stored headers without values", () => {
    assert.deepEqual(authHeaders({ type: "none" }), {});
    assert.deepEqual(authHeaders({ type: "bearer", token: " Bearer abc " }), { Authorization: "Bearer abc" });
    assert.deepEqual(authHeaders({ type: "headers", headers: [{ name: "X-API-Key", value: "k" }] }), { "X-API-Key": "k" });
    assert.equal(authHeaders({ type: "bearer", token: "" }), null);
    assert.equal(authHeaders({ type: "headers", headers: [] }), null);
    assert.equal(authHeaders({ type: "headers", headers: [{ name: "Host", value: "x" }] }), null);
    assert.equal(authHeaders({ type: "oauth" }), null);
    assert.deepEqual(authSummary({ Authorization: "Bearer abc" }), { type: "bearer", headerNames: ["Authorization"] });
    assert.deepEqual(authSummary({ Authorization: "Basic abc" }), { type: "headers", headerNames: ["Authorization"] });
    assert.deepEqual(authSummary({}), { type: "none", headerNames: [] });
  });

  it("lets admins add, edit, disable and delete, members only read, and never returns secrets", async (t) => {
    const events = captureProductEvents(t);
    assert.deepEqual(await addMcpServer(asMember, { name: "Orders", url: fake.url }), { ok: false, status: 403, error: "forbidden_role" });
    assert.deepEqual(await addMcpServer(asAdmin, { name: " ", url: fake.url }), { ok: false, status: 400, error: "invalid_name" });
    assert.deepEqual(await addMcpServer(asAdmin, { name: "Orders", url: "ftp://x" }), { ok: false, status: 400, error: "invalid_url" });
    assert.deepEqual(await addMcpServer(asAdmin, { name: "Orders", url: fake.url, auth: { type: "bearer" } }), { ok: false, status: 400, error: "invalid_auth" });

    const added = await addMcpServer(asAdmin, { name: "Orders", url: fake.url, auth: { type: "bearer", token: "tok-123" } });
    assert.ok(added.ok);
    assert.equal((await events.next()).event, "waka_connection_started");
    const connected = await events.next();
    assert.deepEqual([connected.event, connected.distinct_id], ["waka_connector_connected", admin]);
    assert.deepEqual(ownProperties(connected), { source: "web", product: "waka", org_id: orgId, connector: "custom_mcp", auth: "headers", scope: "team", reconnect: false });
    assert.deepEqual(added.server.auth, { type: "bearer", headerNames: ["Authorization"] });
    assert.equal(added.server.addedBy?.name, "Ada");
    assert.deepEqual(await addMcpServer(asAdmin, { name: "Orders", url: fake.url }), { ok: false, status: 409, error: "name_taken" });

    const listed = await listMcpServerViews(asMember);
    assert.equal(listed.canManage, false);
    assert.deepEqual(listed.servers.map((server) => server.name), ["Orders"]);
    assert.equal(JSON.stringify(listed).includes("tok-123"), false);
    const stored = await db.query.mcpServer.findFirst({ where: { id: added.server.id } }).then(requireRow);
    assert.equal(stored.headersCiphertext?.includes("tok-123"), false);

    assert.deepEqual(await editMcpServer(asMember, added.server.id, { enabled: false }), { ok: false, status: 403, error: "forbidden_role" });
    assert.deepEqual(await editMcpServer(asOtherAdmin, added.server.id, { enabled: false }), { ok: false, status: 404, error: "not_found" });
    assert.deepEqual(await editMcpServer(asAdmin, added.server.id, {}), { ok: false, status: 400, error: "invalid_input" });
    const renamed = await editMcpServer(asAdmin, added.server.id, { name: "Order desk", enabled: false });
    assert.ok(renamed.ok);
    assert.deepEqual([renamed.server.name, renamed.server.enabled, renamed.server.auth.type], ["Order desk", false, "bearer"]);
    const rekeyed = await editMcpServer(asAdmin, added.server.id, { auth: { type: "headers", headers: [{ name: "X-API-Key", value: "k2" }] } });
    assert.ok(rekeyed.ok);
    assert.deepEqual(rekeyed.server.auth, { type: "headers", headerNames: ["X-API-Key"] });
    const cleared = await editMcpServer(asAdmin, added.server.id, { auth: { type: "none" } });
    assert.ok(cleared.ok);
    assert.equal((await db.query.mcpServer.findFirst({ where: { id: added.server.id } }).then(requireRow)).headersCiphertext, null);

    assert.deepEqual(await removeMcpServer(asMember, added.server.id), { ok: false, status: 403, error: "forbidden_role" });
    assert.deepEqual(await removeMcpServer(asAdmin, added.server.id), { ok: true });
    assert.deepEqual(await removeMcpServer(asAdmin, added.server.id), { ok: false, status: 404, error: "not_found" });
    assert.equal((await events.next()).event, "waka_connection_started");
    assert.equal((await events.next()).event, "waka_connection_failed");
    assert.equal((await events.next()).event, "waka_connector_disconnected");
    await events.none();
  });

  it("offers favicons for HTTPS servers and the icon a server declares", async () => {
    const remote = await addMcpServer(asAdmin, { name: "Remote", url: "https://mcp.example.com/mcp" });
    assert.ok(remote.ok);
    assert.deepEqual(remote.server.icons, ["https://mcp.example.com/favicon.ico", "https://example.com/favicon.ico"]);
    const local = await addMcpServer(asAdmin, { name: "Local", url: fake.url, auth: { type: "bearer", token: "tok-123" } });
    assert.ok(local.ok);
    assert.deepEqual(local.server.icons, []);

    const inline = "data:image/svg+xml;base64,PHN2Zy8+";
    const branded = await startFakeMcpServer({ tools: [], icons: [{ src: "https://elsewhere.example/icon.png" }, { src: inline }] });
    try {
      const tested = await testMcpServer(asAdmin, { url: branded.url, auth: { type: "none" } });
      assert.deepEqual(tested.ok && tested.result.ok && tested.result.server, { name: "fake-mcp", version: "1.2.3", icon: inline });
    } finally {
      await branded.close();
    }
  });

  it("shows members only a server's origin, since keys can sit in the URL's path or query", async () => {
    const keyed = "https://mcp.example.com/s/path-key-123/mcp?key=query-key-456";
    const added = await addMcpServer(asAdmin, { name: "Keyed", url: keyed });
    assert.ok(added.ok);
    assert.equal(added.server.url, keyed);
    const forAdmin = await listMcpServerViews(asAdmin);
    assert.equal(forAdmin.servers.find((server) => server.name === "Keyed")?.url, keyed);
    const forMember = await listMcpServerViews(asMember);
    assert.equal(forMember.servers.find((server) => server.name === "Keyed")?.url, "https://mcp.example.com");
    assert.equal(/path-key-123|query-key-456/.test(JSON.stringify(forMember)), false);
  });

  it("tests new values for admins and saved servers for members, reporting tools or a reason", async (t) => {
    const events = captureProductEvents(t);
    const probe = await testMcpServer(asAdmin, { url: fake.url, auth: { type: "bearer", token: "tok-123" } });
    assert.ok(probe.ok);
    assert.deepEqual(probe.result, { ok: true, server: { name: "fake-mcp", version: "1.2.3" }, tools: [{ name: "lookup", description: "Look up an order." }] });

    await events.none();
    const denied = await testMcpServer(asAdmin, { manual: true, url: fake.url, auth: { type: "bearer", token: "nope-secret" } });
    assert.ok(denied.ok && !denied.result.ok);
    assert.equal(!denied.result.ok && denied.result.error, "unauthorized");
    assert.equal(JSON.stringify(denied).includes("nope-secret"), false);
    const tested = await events.next();
    assert.equal(tested.event, "waka_connection_test_finished");
    assert.deepEqual(ownProperties(tested), {
      product: "waka", source: "web", org_id: orgId, kind: "custom_mcp", auth_method: "bearer", outcome: "failed", reason: "authentication",
    });

    assert.deepEqual(await testMcpServer(asMember, { url: fake.url }), { ok: false, status: 403, error: "forbidden_role" });
    assert.deepEqual(await testMcpServer(asMember, {}), { ok: false, status: 400, error: "invalid_input" });

    const saved = await addMcpServer(asAdmin, { name: "Saved", url: fake.url, auth: { type: "bearer", token: "tok-123" } });
    assert.ok(saved.ok);
    const byMember = await testMcpServer(asMember, { id: saved.server.id });
    assert.ok(byMember.ok && byMember.result.ok);
    // Editing only the URL reuses the saved credentials.
    const sameKey = await testMcpServer(asAdmin, { id: saved.server.id, url: fake.url });
    assert.ok(sameKey.ok && sameKey.result.ok);
    assert.deepEqual(await testMcpServer(asOtherAdmin, { id: saved.server.id }), { ok: false, status: 404, error: "not_found" });

    // When the connection fails, the server's explanation goes to admins only; members see the reason code and status.
    const broken = await addMcpServer(asAdmin, { name: "Broken", url: fake.url, auth: { type: "bearer", token: "wrong-token-1" } });
    assert.ok(broken.ok);
    assert.deepEqual(await testMcpServer(asMember, { id: broken.server.id }), { ok: true, result: { ok: false, error: "unauthorized", status: 401 } });
    const forAdmin = await testMcpServer(asAdmin, { id: broken.server.id });
    assert.ok(forAdmin.ok && !forAdmin.result.ok && forAdmin.result.detail);

    // Saved credentials do not follow a new hostname: testing and saving both need auth entered again.
    const elsewhere = fake.url.replace("127.0.0.1", "localhost");
    assert.deepEqual(await testMcpServer(asAdmin, { id: saved.server.id, url: elsewhere }), { ok: false, status: 400, error: "auth_required" });
    assert.deepEqual(await editMcpServer(asAdmin, saved.server.id, { url: elsewhere }), { ok: false, status: 400, error: "auth_required" });
    const moved = await editMcpServer(asAdmin, saved.server.id, { url: elsewhere, auth: { type: "bearer", token: "tok-123" } });
    assert.ok(moved.ok);
    assert.equal(moved.server.url, elsewhere);
  });

  it("lets admins toggle allowExternalChannels and exposes externalPermissionsEnabled from the feature flag", async () => {
    const prevFlag = process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS;
    try {
      process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = "off";
      const added = await addMcpServer(asAdmin, { name: "Partner Desk", url: "https://partner.example.com/mcp" });
      assert.ok(added.ok);
      assert.equal(added.server.allowExternalChannels, false);

      const listOff = await listMcpServerViews(asAdmin);
      assert.equal(listOff.externalPermissionsEnabled, false);

      process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = asAdmin.organizationId;
      const listOn = await listMcpServerViews(asAdmin);
      assert.equal(listOn.externalPermissionsEnabled, true);

      assert.deepEqual(await editMcpServer(asMember, added.server.id, { allowExternalChannels: true }), { ok: false, status: 403, error: "forbidden_role" });
      assert.deepEqual(await editMcpServer(asAdmin, added.server.id, { allowExternalChannels: "yes" }), { ok: false, status: 400, error: "invalid_input" });

      const enabled = await editMcpServer(asAdmin, added.server.id, { allowExternalChannels: true });
      assert.ok(enabled.ok);
      assert.equal(enabled.server.allowExternalChannels, true);

      const disabled = await editMcpServer(asAdmin, added.server.id, { allowExternalChannels: false });
      assert.ok(disabled.ok);
      assert.equal(disabled.server.allowExternalChannels, false);
    } finally {
      if (prevFlag === undefined) delete process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS;
      else process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = prevFlag;
    }
  });
});
