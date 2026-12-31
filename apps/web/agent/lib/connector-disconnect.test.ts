import { slackRoomFixture } from "./slack-room-fixture";
import { db, tables, webThreadId } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";

import type { ToolContext } from "eve/tools";

import { disconnectConnectorAccount } from "../../lib/disconnect-connector";
import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { turnConnectors } from "../integrations/turn-fixture";
import { connectorTools } from "../integrations/connectors";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");

const orgId = randomUUID();
const adminUserId = randomUUID();
const adminMemberId = randomUUID();
const memberUserId = randomUUID();
const regularMemberId = randomUUID();
const peerUserId = randomUUID();
const peerMemberId = randomUUID();

const testEnv: NodeJS.ProcessEnv = {
  ...process.env,
  OOMOL_CONNECTOR_BASE_URL: "https://connector.test",
  OOMOL_PERSONAL_API_KEY: "team-key-test",
  OOMOL_PROJECT_ID: "proj-test",
  OOMOL_PROJECT_API_KEY: "proj-key-test",
};

function makeSession(
  userId: string,
  memberId: string,
  authenticator: "waka-web" | "waka-slack" | "waka-telegram" | "waka-whatsapp" = "waka-web",
  extra: Record<string, unknown> = {},
) {
  const auth = memberAuth(authenticator, { orgId, userId, memberId }, { webThreadId: webThreadId(memberId), ...extra });
  return { id: userId, auth: { current: auth, initiator: auth } };
}

async function exec<TOut = Record<string, unknown>>(
  tool: { execute?: (input: never, ctx: ToolContext) => unknown },
  input: unknown,
  ctx: ToolContext,
): Promise<TOut> {
  return await (tool.execute as (i: unknown, c: ToolContext) => Promise<TOut>)(input, ctx);
}

before(async () => {
  await db.insert(tables.organization).values({ id: orgId, name: "Disconnect Test Org", slug: `disc-${orgId.slice(0, 8)}` });
  await db.insert(tables.user).values([
    { id: adminUserId, name: "Tom Admin", email: `tom-${adminUserId.slice(0, 6)}@example.test`, emailVerified: true, locale: "zh" },
    { id: memberUserId, name: "Mia Member", email: `mia-${memberUserId.slice(0, 6)}@example.test`, emailVerified: true, locale: "en" },
    { id: peerUserId, name: "Bob Peer", email: `bob-${peerUserId.slice(0, 6)}@example.test`, emailVerified: true, locale: "en" },
  ]);
  await db.insert(tables.member).values([
    { id: adminMemberId, organizationId: orgId, userId: adminUserId, role: "admin" },
    { id: regularMemberId, organizationId: orgId, userId: memberUserId, role: "member" },
    { id: peerMemberId, organizationId: orgId, userId: peerUserId, role: "member" },
  ]);
});

after(async () => {
  await db.delete(tables.connection).where(eq(tables.connection.organizationId, orgId));
  await db.delete(tables.member).where(eq(tables.member.organizationId, orgId));
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(inArray(tables.user.id, [adminUserId, memberUserId, peerUserId]));
  await db.$client.end();
});

async function seedConnection(input: {
  provider: string;
  label: string;
  ownerMemberId: string | null;
  connectedAccountId?: string;
}) {
  const id = randomUUID();
  await db.insert(tables.connection).values({
    id,
    organizationId: orgId,
    provider: input.provider,
    accountLabel: input.label,
    status: "active",
    connectedByUserId: input.ownerMemberId === regularMemberId ? memberUserId : adminUserId,
    connectedAccountId: input.connectedAccountId ?? `ca_${id.slice(0, 8)}`,
    remoteProjectId: "proj-test",
    providerConfigId: `pc_${input.provider}`,
    ownerMemberId: input.ownerMemberId,
    remoteUserId: `ru_${id.slice(0, 8)}`,
    updatedAt: new Date(),
  });
  return id;
}

test("connector_disconnect enforces personal/team permissions, requester-only approval, disambiguation, remote revoke, and scheduled exclusion", async (t) => {
  const revoked: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (init?.method === "DELETE" && url.pathname.startsWith("/v1/saas/connected-accounts/")) {
      revoked.push(decodeURIComponent(url.pathname.split("/").at(-1) ?? ""));
      return Response.json({ ok: true, data: { deleted: true } });
    }
    if (url.pathname.startsWith("/v1/providers/")) {
      const slug = url.pathname.split("/").at(-1) ?? "";
      const displayName = slug === "linear" ? "Linear" : slug === "gmail" ? "Gmail" : slug;
      return Response.json({
        success: true,
        data: {
          service: slug,
          displayName,
          authTypes: ["oauth"],
          categories: [],
          oauthClientConfig: null,
          apiKeyConfig: null,
          customCredentialConfig: null,
        },
      });
    }
    throw new Error(`Unexpected fetch ${init?.method ?? "GET"} ${url}`);
  });

  const miaLinearId = await seedConnection({ provider: "linear", label: "Mia Personal", ownerMemberId: regularMemberId, connectedAccountId: "ca_mia_linear" });
  const peerLinearId = await seedConnection({ provider: "linear", label: "Bob Personal", ownerMemberId: peerMemberId, connectedAccountId: "ca_bob_linear" });
  const teamLinearId = await seedConnection({ provider: "linear", label: "Team Linear", ownerMemberId: null, connectedAccountId: "ca_team_linear" });
  const miaGmail1 = await seedConnection({ provider: "gmail", label: "Work Gmail", ownerMemberId: regularMemberId, connectedAccountId: "ca_gmail_1" });
  const miaGmail2 = await seedConnection({ provider: "gmail", label: "Side Gmail", ownerMemberId: regularMemberId, connectedAccountId: "ca_gmail_2" });

  const events = captureProductEvents(t);
  const tools = connectorTools(testEnv)!;
  assert.ok(tools.connector_disconnect);
  const disc = tools.connector_disconnect;
  const approval = disc.approval as {
    request: (arg: unknown) => Promise<unknown>;
    response: (arg: unknown) => Promise<{ status: string; reason?: string }>;
    prompt: (arg: unknown) => string;
  };

  const { attrs } = await slackRoomFixture(t, orgId, { USENDER: `mia-${memberUserId.slice(0, 6)}@example.test` });
  const miaSession = makeSession(memberUserId, regularMemberId, "waka-slack", attrs("D123:123.45"));
  const sharedSession = makeSession(memberUserId, regularMemberId, "waka-slack", attrs("C123:123.45"));
  const personalInRoom = await approval.request({
    toolInput: { service: "linear", account: "Mia Personal", scope: "personal" }, session: sharedSession,
  });
  assert.equal((personalInRoom as { type: string }).type, "denied");
  const unscopedInRoom = await approval.request({ toolInput: { service: "gmail" }, session: sharedSession });
  for (const denied of [personalInRoom, unscopedInRoom] as { reason: string }[]) {
    assert.match(denied.reason, /direct chat with Setall.*https:\/\/slack\.com\/app_redirect\?.*\/connector\?org=/);
    assert.doesNotMatch(denied.reason, /Gmail|Mia/, "the room learns no account name");
  }
  const adminSession = makeSession(adminUserId, adminMemberId, "waka-web");
  const peerSession = makeSession(peerUserId, peerMemberId, "waka-slack");
  const signal = new AbortController().signal;

  // 1. Missing account or scope (even when unambiguous or multi-account) -> denied with candidate list, no card popped.
  const ambiguous = await approval.request({ toolInput: { service: "gmail" }, session: miaSession, abortSignal: signal, callId: "call-ambiguous" });
  assert.equal((ambiguous as { type?: string }).type, "denied");
  assert.match((ambiguous as { reason?: string }).reason ?? "", /Work Gmail/);
  assert.match((ambiguous as { reason?: string }).reason ?? "", /Side Gmail/);

  const missingAccount = await approval.request({ toolInput: { service: "linear", scope: "personal" }, session: miaSession, abortSignal: signal, callId: "call-missing-acct" });
  assert.equal((missingAccount as { type?: string }).type, "denied");
  assert.match((missingAccount as { reason?: string }).reason ?? "", /Pass both account and scope explicitly/);
  assert.match((missingAccount as { reason?: string }).reason ?? "", /Mia Personal/);

  // 2. Non-admin member cannot disconnect a team account.
  const teamDenied = await approval.request({ toolInput: { service: "linear", account: "Team Linear", scope: "team" }, session: miaSession, abortSignal: signal, callId: "call-team-denied" });
  assert.equal((teamDenied as { type?: string }).type, "denied");
  assert.match((teamDenied as { reason?: string }).reason ?? "", /Only a team admin/);
  await assert.rejects(
    () => exec(disc, { service: "linear", account: "Team Linear", scope: "team" }, { session: miaSession, approval: { responder: { type: "user", id: memberUserId } }, abortSignal: signal, callId: "call-team-denied" } as unknown as ToolContext),
    /Only a team admin/,
  );

  // 3. Member cannot see or disconnect another member's personal account.
  const peerDenied = await approval.request({ toolInput: { service: "linear", account: "Bob Personal", scope: "personal" }, session: miaSession, abortSignal: signal, callId: "call-peer-denied" });
  assert.equal((peerDenied as { type?: string }).type, "denied");

  // 4. Member disconnecting own personal account requests approval with localized prompt naming service, account, and scope.
  const personalApproval = await approval.request({
    toolInput: { service: "linear", account: "Mia Personal", scope: "personal", language: "zh" },
    session: miaSession,
    abortSignal: signal,
    callId: "call-personal-ok",
  });
  assert.equal(personalApproval, "user-approval");
  const zhPrompt = approval.prompt({ input: { service: "linear", account: "Mia Personal", scope: "personal", language: "zh" } });
  assert.match(zhPrompt, /Linear/);
  assert.match(zhPrompt, /Mia Personal/);
  assert.match(zhPrompt, /个人/);

  // 5. Only the requester can approve/reject the confirmation card (another Slack member is rejected).
  const wrongResponder = await approval.response({
    request: { principal: miaSession.auth.current },
    response: { principal: peerSession.auth.current },
  });
  assert.equal(wrongResponder.status, "rejected");
  const denied = await events.next();
  assert.deepEqual([denied.event, denied.distinct_id, denied.properties.reason],
    ["waka_approval_action_failed", peerUserId, "wrong_requester"]);
  const approve = async (session: typeof miaSession, callId: string) => {
    const response = await approval.response({
      session, request: { principal: session.auth.current, callId },
      response: { principal: session.auth.current, decision: "approve" },
    });
    assert.equal(response.status, "allowed");
  };
  await approve(miaSession, "call-personal-ok");

  // 6. Defense-in-depth: execute without approval is rejected without deleting the DB row.
  await assert.rejects(
    () => exec(disc, { service: "linear", account: "Mia Personal", scope: "personal" }, { session: miaSession, abortSignal: signal, callId: "call-personal-ok" } as unknown as ToolContext),
    /requires user confirmation/,
  );
  assert.ok(await db.query.connection.findFirst({ where: { id: miaLinearId } }));

  // A missing pin must not become executable if Eve rechecks policy after the response.
  await approve(miaSession, "lost-pin");
  const lost = { service: "linear", account: "Mia Personal", scope: "personal" };
  await approval.request({ toolInput: lost, session: miaSession, abortSignal: signal, callId: "lost-pin" });
  await assert.rejects(() => exec(disc, lost, {
    session: miaSession, approval: { responder: { type: "user", id: memberUserId } }, abortSignal: signal, callId: "lost-pin",
  } as unknown as ToolContext), /was not disconnected/);
  assert.ok(await db.query.connection.findFirst({ where: { id: miaLinearId } }));

  // 7. Approved personal disconnect deletes the local row and revokes the remote OOMOL connection.
  const personalDone = await exec<{ ok: boolean; status: string; serviceName: string; account: string; scope: string }>(
    disc,
    { service: "linear", account: "Mia Personal", scope: "personal", language: "zh" },
    { session: miaSession, approval: { responder: { type: "user", id: memberUserId } }, abortSignal: signal, callId: "call-personal-ok" } as unknown as ToolContext,
  );
  assert.deepEqual(personalDone, { ok: true, status: "disconnected", service: "linear", serviceName: "Linear", account: "Mia Personal", scope: "personal" });
  assert.equal(await db.query.connection.findFirst({ where: { id: miaLinearId } }), undefined);
  assert.ok(revoked.includes("ca_mia_linear"));
  // Peer's personal account and team account remain untouched.
  assert.ok(await db.query.connection.findFirst({ where: { id: peerLinearId } }));
  assert.ok(await db.query.connection.findFirst({ where: { id: teamLinearId } }));

  // 8. Admin can disconnect the team account after confirmation (English prompt).
  const teamApproval = await approval.request({
    toolInput: { service: "linear", account: "Team Linear", scope: "team", language: "en" },
    session: adminSession,
    abortSignal: signal,
    callId: "call-team-ok",
  });
  assert.equal(teamApproval, "user-approval");
  const enPrompt = approval.prompt({ input: { service: "linear", account: "Team Linear", scope: "team", language: "en" } });
  assert.match(enPrompt, /Disconnect Linear account "Team Linear" \(team\)/);

  await approve(adminSession, "call-team-ok");
  const teamDone = await exec<{ ok: boolean; status: string; scope: string }>(
    disc,
    { service: "linear", account: "Team Linear", scope: "team", language: "en" },
    { session: adminSession, approval: { responder: { type: "user", id: adminUserId } }, abortSignal: signal, callId: "call-team-ok" } as unknown as ToolContext,
  );
  assert.equal(teamDone.ok, true);
  assert.equal(teamDone.status, "disconnected");
  assert.equal(teamDone.scope, "team");
  assert.equal(await db.query.connection.findFirst({ where: { id: teamLinearId } }), undefined);
  assert.ok(revoked.includes("ca_team_linear"));
  assert.equal((await events.next()).distinct_id, memberUserId);
  const sent = await events.next();
  assert.deepEqual(ownProperties(sent), { source: "agent", product: "waka", org_id: orgId, connector: "linear" });
  assert.deepEqual([sent.event, sent.distinct_id], ["waka_connector_disconnected", adminUserId]);

  // 9. Stale card safety: if the approved connection is replaced by a new row (even with the same label) before Approve,
  //    even if Eve re-runs approval.request on resume with the same callId, the originally pinned ID stays immutable and
  //    execute refuses, leaving the replacement connection untouched!
  assert.equal(
    await approval.request({ toolInput: { service: "gmail", account: "Work Gmail", scope: "personal" }, session: miaSession, abortSignal: signal, callId: "call-stale-swap" }),
    "user-approval",
  );
  await approve(miaSession, "call-stale-swap");
  await db.delete(tables.connection).where(eq(tables.connection.id, miaGmail1));
  const replacementGmailId = await seedConnection({ provider: "gmail", label: "Work Gmail", ownerMemberId: regularMemberId, connectedAccountId: "ca_gmail_replacement" });
  assert.equal(
    await approval.request({ toolInput: { service: "gmail", account: "Work Gmail", scope: "personal" }, session: miaSession, abortSignal: signal, callId: "call-stale-swap" }),
    "user-approval",
  );
  await assert.rejects(
    () => exec(
      disc,
      { service: "gmail", account: "Work Gmail", scope: "personal" },
      { session: miaSession, approval: { responder: { type: "user", id: memberUserId } }, abortSignal: signal, callId: "call-stale-swap" } as unknown as ToolContext,
    ),
    /changed while waiting for confirmation/,
  );
  assert.ok(await db.query.connection.findFirst({ where: { id: replacementGmailId } }));
  assert.equal(revoked.includes("ca_gmail_replacement"), false);

  await t.test("a reconnect on the same row invalidates the review", async () => {
    const callId = randomUUID();
    const input = { service: "gmail", account: "Work Gmail", scope: "personal" };
    assert.equal(await approval.request({ toolInput: input, session: miaSession, abortSignal: signal, callId }), "user-approval");
    await approve(miaSession, callId);
    const next = randomUUID(), count = revoked.length;
    await db.update(tables.connection).set({ connectedAccountId: next }).where(eq(tables.connection.id, replacementGmailId));
    await assert.rejects(() => exec(disc, input, {
      session: miaSession, approval: { responder: { type: "user", id: memberUserId } }, abortSignal: signal, callId,
    } as unknown as ToolContext), /changed while waiting/);
    assert.equal((await db.query.connection.findFirst({ where: { id: replacementGmailId } }))?.connectedAccountId, next);
    assert.equal(revoked.length, count);

    // The provider binding can also change after the tool has resolved its account.
    const actor = { organizationId: orgId, userId: memberUserId, role: "member" };
    const result = await disconnectConnectorAccount(actor, "gmail", replacementGmailId,
      { disconnect: async () => { throw new Error("Unexpected provider revoke"); } }, "ca_gmail_replacement");
    assert.deepEqual(result, { ok: false, status: 409, error: "connection_changed" });
    assert.equal((await db.query.connection.findFirst({ where: { id: replacementGmailId } }))?.connectedAccountId, next);
  });

  // 10. Disambiguated multi-account disconnect removes only the named Gmail account.
  assert.equal(
    await approval.request({ toolInput: { service: "gmail", account: "Work Gmail", scope: "personal" }, session: miaSession, abortSignal: signal, callId: "call-gmail-ok" }),
    "user-approval",
  );
  await approve(miaSession, "call-gmail-ok");
  await exec(
    disc,
    { service: "gmail", account: "Work Gmail", scope: "personal" },
    { session: miaSession, approval: { responder: { type: "user", id: memberUserId } }, abortSignal: signal, callId: "call-gmail-ok" } as unknown as ToolContext,
  );
  assert.equal(await db.query.connection.findFirst({ where: { id: replacementGmailId } }), undefined);
  assert.ok(await db.query.connection.findFirst({ where: { id: miaGmail2 } }));

  // 11. Scheduled runs never receive connector_disconnect from defineDynamic.
  t.mock.property(process, "env", testEnv);
  const scheduledSession = makeSession(adminUserId, adminMemberId, "waka-web", { scheduledOccurrenceId: "occ_1" });
  const scheduledToolset = await turnConnectors({ session: scheduledSession });
  assert.ok(scheduledToolset);
  assert.equal("connector_disconnect" in scheduledToolset, false);
  const interactiveToolset = await turnConnectors({ session: adminSession });
  assert.ok(interactiveToolset);
  assert.equal("connector_disconnect" in interactiveToolset, true);
});
