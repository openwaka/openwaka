import { slackRoomFixture } from "./slack-room-fixture";
import { db, tables, webThreadId, setConnectionToolPolicy } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";

import type { ToolContext } from "eve/tools";

import dynamicAskQuestion from "../tools/ask_question";
import { openConnectLink } from "../../lib/connect-link";
import { connectorTools } from "../integrations/connectors";
import { signInEndedCard, signInEndedText } from "./telegram-sign-in";
import type { connectorSignIn } from "./connector-sign-in";
import {
  SLACK_SIGN_IN_CANCEL_ACTION_ID,
  SLACK_SIGN_IN_OPEN_ACTION_ID,
  consumeSlackSignInResponseUrl,
  deliverSlackSignInResponseUrl,
  isTrustedSlackResponseUrl,
  parseChatAppSignIn,
  parseSignInTarget,
  parseSlackSignInCancelPayload,
  postSlackSignInCard,
  readSlackSignInSettled,
  resolveSignInLocale,
  slackSignInEndedCard,
  slackSignInModal,
  slackSignInOpenCard,
  storeSlackSignInResponseUrl,
  storeSlackSignInSettled,
} from "./slack-sign-in";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");

const orgId = randomUUID();
const adminUserId = randomUUID();
const adminMemberId = randomUUID();
const memberUserId = randomUUID();
const regularMemberId = randomUUID();

const testEnv: NodeJS.ProcessEnv = {
  ...process.env,
  BETTER_AUTH_URL: "https://waka.test",
  CHANNEL_SECRET_KEY: process.env.CHANNEL_SECRET_KEY || "test-channel-secret-key-32chars!!",
  OOMOL_CONNECTOR_BASE_URL: "https://connector.test",
  OOMOL_PERSONAL_API_KEY: "team-key-test",
  OOMOL_PROJECT_ID: "proj-test",
  OOMOL_PROJECT_API_KEY: "proj-key-test",
};

function makeSession(
  userId: string,
  memberId: string,
  authenticator: "waka-web" | "waka-slack" = "waka-web",
) {
  const auth = memberAuth(authenticator, { orgId, userId, memberId }, { webThreadId: webThreadId(memberId) });
  return { auth: { current: auth, initiator: auth } };
}

before(async () => {
  await db.insert(tables.organization).values({ id: orgId, name: "Sign-In Test Org", slug: `signin-${orgId.slice(0, 8)}` });
  await db.insert(tables.user).values([
    { id: adminUserId, name: "Tom Admin", email: `tom-${adminUserId.slice(0, 6)}@example.test`, emailVerified: true, locale: "zh" },
    { id: memberUserId, name: "Mia Member", email: `mia-${memberUserId.slice(0, 6)}@example.test`, emailVerified: true, locale: "en" },
  ]);
  await db.insert(tables.member).values([
    { id: adminMemberId, organizationId: orgId, userId: adminUserId, role: "admin" },
    { id: regularMemberId, organizationId: orgId, userId: memberUserId, role: "member" },
  ]);
});

after(async () => {
  await db.delete(tables.connection).where(eq(tables.connection.organizationId, orgId));
  await db.delete(tables.member).where(eq(tables.member.organizationId, orgId));
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(inArray(tables.user.id, [adminUserId, memberUserId]));
  await db.$client.end();
});

describe("Slack sign-in cards and response_url settlement", () => {
  it("offers another button in Slack and another link in Telegram and plain text", () => {
    for (const [locale, button, link] of [["en", "button", "link"], ["zh", "按钮", "新链接"], ["pt-BR", "botão", "link"], ["de", "Schaltfläche", "Link"]] as const) {
      for (const ending of ["expired", "failed"] as const) {
        const input = { locale, ending, scope: "personal", service: "Mail" } as const;
        assert.ok(JSON.stringify(slackSignInEndedCard(input).blocks).includes(button));
        assert.ok(signInEndedCard(input).text.split("\n").at(-1)!.includes(link));
        assert.ok(signInEndedText(input).split("\n").at(-1)!.includes(link));
      }
    }
  });

  it("parses connector and chat-app sign-in names", () => {
    assert.deepEqual(parseSignInTarget("connector:posthog:team:new:0123456789abcdef"), {
      kind: "connector",
      service: "posthog",
      scope: "team",
    });
    assert.deepEqual(parseSignInTarget("connector:posthog:personal:conn-1:0123456789abcdef"), {
      kind: "connector",
      service: "posthog",
      scope: "personal",
      connectionId: "conn-1",
    });
    assert.deepEqual(parseChatAppSignIn("chat-app:whatsapp:0123456789abcdef"), {
      channel: "whatsapp",
      scope: "personal",
    });
    assert.deepEqual(parseChatAppSignIn("chat-app:telegram:0123456789abcdef"), {
      channel: "telegram",
      scope: "personal",
    });
    assert.deepEqual(parseSignInTarget("chat-app:slack:0123456789abcdef"), {
      kind: "chat-app",
      channel: "slack",
      scope: "team",
    });
    assert.equal(parseSignInTarget("other:thing"), null);
  });

  it("renders localized open cards with open/cancel action_ids and button-free ended cards", () => {
    const cancel = { channelId: "C123", threadTs: "1700.1", turnId: "turn-1", interactionId: "int-1", userId: "U123" };
    const open = slackSignInOpenCard({
      locale: "zh",
      scope: "team",
      service: "PostHog",
      instructions: "打开链接，为团队连接 PostHog。",
      url: "https://waka.test/connect/abc",
      interactionId: "int-1",
      cancel,
    });
    assert.equal(open.blocks.length, 2);
    const actions = open.blocks[1] as { type: string; elements: Record<string, unknown>[] };
    assert.equal(actions.type, "actions");
    assert.equal(actions.elements[0]?.action_id, SLACK_SIGN_IN_OPEN_ACTION_ID);
    assert.equal(actions.elements[0]?.value, "int-1");
    assert.equal(actions.elements[0]?.url, "https://waka.test/connect/abc");
    assert.equal(actions.elements[1]?.action_id, SLACK_SIGN_IN_CANCEL_ACTION_ID);
    assert.deepEqual(parseSlackSignInCancelPayload(String(actions.elements[1]?.value)), cancel);

    const connected = slackSignInEndedCard({
      locale: "zh",
      scope: "personal",
      service: "PostHog",
      ending: "connected",
      account: { label: "tom's PostHog", scope: "personal" },
    });
    assert.equal(connected.blocks.length, 1);
    assert.equal(connected.blocks.some((block) => block.type === "actions"), false);
    const sectionText = String((connected.blocks[0] as { text?: { text?: string } }).text?.text ?? "");
    assert.match(sectionText, /PostHog 已连接/);
    assert.match(sectionText, /tom's PostHog · 个人账号/);

    // The scope was picked on the page: the card shows the account's own, or neither when it cannot be told apart.
    const chosen = { locale: "en", scope: "choose", service: "PostHog", ending: "connected" } as const;
    const text = (card: ReturnType<typeof slackSignInEndedCard>) => (card.blocks[0] as { text: { text: string } }).text.text;
    assert.match(text(slackSignInEndedCard({ ...chosen, account: { label: "Team PostHog", scope: "team" } })), /\nTeam PostHog · Team account\n/);
    assert.equal(text(slackSignInEndedCard(chosen)), ":white_check_mark: *PostHog connected*\nPicking up your request now…");
    assert.match(text(slackSignInOpenCard({ ...chosen, url: "https://waka.test/connect/abc", interactionId: "int-2" })), /^\*Connect PostHog\*$/);

    const cancelled = slackSignInEndedCard({
      locale: "en",
      scope: "team",
      service: "PostHog",
      ending: "cancelled",
    });
    assert.equal(cancelled.blocks.some((block) => block.type === "actions"), false);
    assert.match(String((cancelled.blocks[0] as { text?: { text?: string } }).text?.text ?? ""), /PostHog connection cancelled/);
  });

  it("keeps the link and a personal account's name out of a shared room", () => {
    const link = { service: "Gmail", scope: "choose" as const, instructions: "Open the link.", url: "https://waka.test/connect/abc" };
    for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
      const room = slackSignInOpenCard({ ...link, locale, interactionId: "int-3", requester: "U123" });
      assert.doesNotMatch(JSON.stringify(room), /https?:|Open the link/);
      assert.match(JSON.stringify(room.blocks), /<@U123>/);
      const modal = JSON.stringify(slackSignInModal({ ...link, locale, slackUserId: "U123", expiresAt: 0 }));
      assert.match(modal, /https:\/\/waka\.test\/connect\/abc/);
      // Slack refuses an empty button value.
      assert.doesNotMatch(modal, /"value":""/);
      const ended = { locale, scope: "choose" as const, service: "Gmail", ending: "connected" as const, shared: true };
      assert.doesNotMatch(JSON.stringify(slackSignInEndedCard({ ...ended, account: { label: "me@example.com", scope: "personal" } })), /me@example/);
      assert.match(JSON.stringify(slackSignInEndedCard({ ...ended, account: { label: "Shared inbox", scope: "team" } })), /Shared inbox/);
      // Whatever the link leads to, a room's card never holds one. The button finds it for the person who may press it.
      for (const ending of ["later", "failed", "expired"] as const) {
        const card = JSON.stringify(slackSignInEndedCard({ ...ended, ending, url: link.url, interactionId: "int-3" }).blocks);
        assert.doesNotMatch(card, /https?:/);
        assert.equal(card.includes(SLACK_SIGN_IN_OPEN_ACTION_ID) && card.includes('"value":"int-3"'), ending === "later");
      }
    }
  });

  it("offers a way on after an unfinished sign-in in a private chat", () => {
    const elements = (ending: "later" | "failed" | "expired", url: string) =>
      (slackSignInEndedCard({ locale: "en", scope: "personal", service: "Gmail", ending, url, interactionId: "int-4" }).blocks[1] as { elements: Record<string, unknown>[] }).elements[0]!;
    assert.deepEqual(elements("later", "https://waka.test/connect/abc"), {
      type: "button", action_id: SLACK_SIGN_IN_OPEN_ACTION_ID, text: { type: "plain_text", text: "Connect Gmail" }, url: "https://waka.test/connect/abc", value: "int-4",
    });
    for (const ending of ["failed", "expired"] as const) {
      assert.deepEqual(elements(ending, "https://waka.test/connector/gmail?org=o"), {
        type: "button", action_id: "waka_sign_in:page", text: { type: "plain_text", text: "Open the Gmail page" }, url: "https://waka.test/connector/gmail?org=o",
      });
    }
  });

  it("validates Slack response_url origins and persists/replaces ephemeral cards atomically", async () => {
    assert.equal(isTrustedSlackResponseUrl("https://hooks.slack.com/actions/T1/B1/xyz", { NODE_ENV: "production" }), true);
    assert.equal(isTrustedSlackResponseUrl("http://hooks.slack.com/actions/T1/B1/xyz", { NODE_ENV: "production" }), false);
    assert.equal(isTrustedSlackResponseUrl("https://evil.example/actions/T1", { NODE_ENV: "production" }), false);
    assert.equal(
      isTrustedSlackResponseUrl("http://127.0.0.1:4567/response/1", { NODE_ENV: "test", WAKA_E2E_SLACK_ORIGIN: "http://127.0.0.1:4567" }),
      true,
    );

    const interactionId = `int-${randomUUID()}`;
    const responseUrl = "https://hooks.slack.com/actions/T123/456/secret";
    assert.equal(await storeSlackSignInResponseUrl(interactionId, responseUrl), true);
    assert.equal(await consumeSlackSignInResponseUrl(interactionId), responseUrl);
    // Consumed once so a retry cannot double-post.
    assert.equal(await consumeSlackSignInResponseUrl(interactionId), null);

    const settled = slackSignInEndedCard({ locale: "zh", scope: "team", service: "PostHog", ending: "connected", account: { label: "Team PostHog", scope: "team" } });
    await storeSlackSignInSettled(interactionId, settled);
    assert.deepEqual(await readSlackSignInSettled(interactionId), settled);

    const posted: { url: string; body: Record<string, unknown> }[] = [];
    const ok = await deliverSlackSignInResponseUrl(responseUrl, settled, (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      posted.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      return new Response("ok", { status: 200 });
    }) as typeof fetch);
    assert.equal(ok, true);
    assert.equal(posted.length, 1);
    assert.equal(posted[0]?.url, responseUrl);
    assert.equal(posted[0]?.body.replace_original, true);
    assert.deepEqual(posted[0]?.body.blocks, settled.blocks);
  });

  it("posts Slack DM connect cards via chat.postMessage preserving thread_ts without conversations.open", async () => {
    const card = slackSignInOpenCard({
      locale: "zh",
      scope: "personal",
      service: "PostHog",
      instructions: "打开链接，连接你自己的 PostHog 账号。",
      url: "https://waka.test/connect/dm123",
      interactionId: "int-dm-1",
    });
    const requests: { url: string; auth: string | null; body: Record<string, unknown> }[] = [];
    const posted = await postSlackSignInCard({
      botToken: "xoxb-test-token",
      channelId: "D987654",
      threadTs: "1700000000.000100",
      card,
      env: { SLACK_API_URL: "http://127.0.0.1:4567/api/" },
      fetchFn: (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const headers = new Headers(init?.headers);
        requests.push({
          url: String(input),
          auth: headers.get("authorization"),
          body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
        });
        return new Response(JSON.stringify({ ok: true, channel: "D987654", ts: "1700000001.000200" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });
    assert.deepEqual(posted, { channelId: "D987654", ts: "1700000001.000200" });
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.url, "http://127.0.0.1:4567/api/chat.postMessage");
    assert.equal(requests[0]?.auth, "Bearer xoxb-test-token");
    assert.equal(requests[0]?.body.channel, "D987654");
    assert.equal(requests[0]?.body.thread_ts, "1700000000.000100");
    assert.deepEqual(requests[0]?.body.blocks, card.blocks);
  });

  it("resolves locale from connector and chat-app instructions", () => {
    const target = parseSignInTarget("chat-app:telegram:0123456789abcdef")!;
    assert.equal(
      resolveSignInLocale(
        "打开链接，绑定你自己的 Telegram 账号。链接 1 小时内有效，只供你本人使用，请不要转发。在 Telegram 里点 Start 完成后，我会回到这里确认。",
        target,
        "Telegram",
        "en",
      ),
      "zh",
    );
  });
});

describe("admin personal-vs-team scope guard and ask_question tool", () => {
  it("exposes ask_question in interactive sessions and hides it in scheduled runs", async () => {
    const interactive = await dynamicEvaluate(dynamicAskQuestion)({
      session: makeSession(adminUserId, adminMemberId, "waka-web"),
    }) as { description?: string } | null;
    assert.ok(interactive);
    assert.match(interactive.description ?? "", /Ask the user a question/);
    assert.match(interactive.description ?? "", /do not add any recommendation tag/i);
    assert.doesNotMatch(interactive.description ?? "", /end its label with "\(Recommended\)"/);

    const scheduledAuth = memberAuth("waka-web", { orgId, userId: adminUserId, memberId: adminMemberId }, {
      webThreadId: webThreadId(adminMemberId),
      scheduledOccurrenceId: "occ-1",
    });
    const scheduled = await dynamicEvaluate(dynamicAskQuestion)({
      session: { auth: { current: scheduledAuth, initiator: scheduledAuth } },
    });
    assert.equal(scheduled, null);
  });

  it("lets a person who gave no scope pick it on the page, and keeps explicit scope and reconnects", async () => {
    const tools = connectorTools(testEnv);
    assert.ok(tools);

    const tokenCalls: string[] = [];
    const providers: ReturnType<typeof connectorSignIn>[] = [];
    process.env.CHANNEL_SECRET_KEY ||= testEnv.CHANNEL_SECRET_KEY;
    const linkOf = async (provider: ReturnType<typeof connectorSignIn>) => {
      const started = await provider.startAuthorization({ principal: { type: "user", id: adminUserId, issuer: "waka" }, callbackUrl: "https://waka.example.test/eve/callback" } as never);
      return openConnectLink(new URL(started.challenge.url!).pathname.split("/").at(-1)!);
    };
    const makeCtx = (userId: string, memberId: string) => ({
      callId: `call-${randomUUID()}`,
      abortSignal: new AbortController().signal,
      session: makeSession(userId, memberId),
      async getToken(provider: unknown, options: { authKey: string }) {
        providers.push(provider as ReturnType<typeof connectorSignIn>);
        tokenCalls.push(options.authKey);
        throw new Error("STOP_BEFORE_OAUTH");
      },
    }) as unknown as ToolContext;

    // 1. Admin without scope -> goes straight to sign-in, with the scope left to the page.
    await assert.rejects(
      async () => { await tools.connector_connect.execute!({ service: "posthog", language: "zh" }, makeCtx(adminUserId, adminMemberId)); },
      /STOP_BEFORE_OAUTH/,
    );
    assert.match(tokenCalls[0] ?? "", /^connector:posthog:choose:new:/);
    assert.equal((await linkOf(providers[0]))?.chooseScope, true);

    // 2. Admin with explicit team scope -> proceeds directly to sign-in with team scope.
    await assert.rejects(
      async () => { await tools.connector_connect.execute!({ service: "posthog", scope: "team", language: "zh" }, makeCtx(adminUserId, adminMemberId)); },
      /STOP_BEFORE_OAUTH/,
    );
    assert.match(tokenCalls[1] ?? "", /^connector:posthog:team:new:/);

    // 3. Admin with explicit personal scope -> proceeds directly to sign-in with personal scope.
    await assert.rejects(
      async () => { await tools.connector_connect.execute!({ service: "posthog", scope: "personal", language: "zh" }, makeCtx(adminUserId, adminMemberId)); },
      /STOP_BEFORE_OAUTH/,
    );
    assert.match(tokenCalls[2] ?? "", /^connector:posthog:personal:new:/);

    // 4. A regular member has the same choice, and can ask for a team account.
    await assert.rejects(
      async () => { await tools.connector_connect.execute!({ service: "posthog", language: "en" }, makeCtx(memberUserId, regularMemberId)); },
      /STOP_BEFORE_OAUTH/,
    );
    assert.match(tokenCalls[3] ?? "", /^connector:posthog:choose:new:/);
    await assert.rejects(async () => tools.connector_connect.execute!(
      { service: "posthog", scope: "team" }, makeCtx(memberUserId, regularMemberId)), /STOP_BEFORE_OAUTH/);
    assert.match(tokenCalls.pop() ?? "", /^connector:posthog:team:new:/);

    // 5. Admin reconnecting an existing named account -> reuses existing scope.
    const existingId = randomUUID();
    await db.insert(tables.connection).values({
      id: existingId,
      organizationId: orgId,
      provider: "posthog",
      accountLabel: "Team PostHog",
      status: "expired",
      connectedByUserId: adminUserId,
      connectedAccountId: `ca_${existingId.slice(0, 8)}`,
      remoteProjectId: "proj-test",
      providerConfigId: "pc_posthog",
      ownerMemberId: null,
      remoteUserId: `ru_${existingId.slice(0, 8)}`,
    });
    await assert.rejects(
      async () => { await tools.connector_connect.execute!({ service: "posthog", account: "Team PostHog", language: "zh" }, makeCtx(adminUserId, adminMemberId)); },
      /STOP_BEFORE_OAUTH/,
    );
    assert.match(tokenCalls[4] ?? "", new RegExp(`^connector:posthog:team:${existingId}:`));
    await assert.rejects(async () => tools.connector_connect.execute!(
      { service: "posthog", account: "Team PostHog" }, makeCtx(memberUserId, regularMemberId)), /team admin/i);
    assert.equal(tokenCalls.length, 5);
    await assert.rejects(async () => tools.connector_connect.execute!(
      { service: "posthog", scope: "team" }, makeCtx(adminUserId, adminMemberId)), /STOP_BEFORE_OAUTH/);
    assert.equal(tokenCalls[5].split(":")[3], existingId);
    await assert.rejects(async () => tools.connector_connect.execute!(
      { service: "posthog", scope: "personal" }, makeCtx(adminUserId, adminMemberId)), /STOP_BEFORE_OAUTH/);
    assert.match(tokenCalls[6], /^connector:posthog:personal:new:/);
    await db.insert(tables.connection).values({
      id: randomUUID(), organizationId: orgId, provider: "posthog", accountLabel: "Other",
      status: "expired", connectedByUserId: adminUserId, ownerMemberId: null,
      connectedAccountId: randomUUID(), remoteProjectId: "proj-test", providerConfigId: "pc_posthog", remoteUserId: randomUUID(),
    });
    await assert.rejects(async () => tools.connector_connect.execute!(
      { service: "posthog", scope: "team" }, makeCtx(adminUserId, adminMemberId)), /Select an account/);
    assert.equal(tokenCalls.length, 7);
    await assert.rejects(async () => tools.connector_connect.execute!(
      { service: "posthog", scope: "team", another: true }, makeCtx(adminUserId, adminMemberId)), /STOP_BEFORE_OAUTH/);
    assert.match(tokenCalls[7], /^connector:posthog:team:new:/);
  });

  it("reports the team account an admin picked on the page, and reconnects a sole expired one in its own scope", async () => {
    const tools = connectorTools(testEnv);
    assert.ok(tools);
    const id = randomUUID();
    const row = {
      id, organizationId: orgId, provider: "stripe", accountLabel: "Team Stripe", status: "active" as const, connectedByUserId: adminUserId,
      connectedAccountId: randomUUID(), remoteProjectId: "proj-test", providerConfigId: "pc_stripe", ownerMemberId: null, remoteUserId: randomUUID(),
    };
    await db.insert(tables.connection).values(row);
    // eve finds the finished sign-in only under the key the call started with, which left the scope open.
    const keys: string[] = [];
    const ctx = (finished: RegExp | null) => ({
      callId: `call-${randomUUID()}`,
      abortSignal: new AbortController().signal,
      session: makeSession(adminUserId, adminMemberId),
      async getToken(provider: { getToken(): Promise<{ token: string }> }, options: { authKey: string }) {
        keys.push(options.authKey);
        return finished?.test(options.authKey) ? { token: id } : provider.getToken();
      },
    }) as unknown as ToolContext;
    assert.deepEqual(await tools.connector_connect.execute!({ service: "stripe" }, ctx(/^connector:stripe:choose:new:/)),
      { ok: true, status: "connected", service: "stripe", account: "Team Stripe", scope: "team" });
    // Asked again with an account that works in either scope: nothing new starts.
    const again = await tools.connector_connect.execute!({ service: "stripe" }, ctx(null)) as Record<string, unknown>;
    assert.equal(again.status, "already_connected");
    // The same call after reconnecting a team account.
    assert.equal((await tools.connector_connect.execute!({ service: "stripe" }, ctx(new RegExp(`^connector:stripe:team:${id}:`))) as Record<string, unknown>).status, "connected");
    await db.update(tables.connection).set({ status: "expired" }).where(eq(tables.connection.id, id));
    keys.length = 0;
    await assert.rejects(async () => tools.connector_connect.execute!({ service: "stripe" }, ctx(null)));
    assert.match(keys[0] ?? "", new RegExp(`^connector:stripe:team:${id}:`));
    await db.delete(tables.connection).where(eq(tables.connection.id, id));
  });

  it("resolves each Slack speaker’s accounts and requires the first personal read in a thread", async t => {
    const action = { service: "linear", actionId: "linear.list_issues", operationType: "read" };
    const executed: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      const payload = JSON.parse(String(init.body));
      if (String(url).endsWith("/mcp")) {
        const structuredContent = payload.params.name === "connector_get_action" ? { action } : { actions: [action] };
        return Response.json({ jsonrpc: "2.0", id: payload.id, result: { structuredContent } });
      }
      executed.push(payload.connectedAccountId);
      return Response.json({ data: { output: [] } });
    });
    const { attrs, room } = await slackRoomFixture(t, orgId, {
      USENDER: `tom-${adminUserId.slice(0, 6)}@example.test`, UOTHER: `mia-${memberUserId.slice(0, 6)}@example.test`,
    });
    const tools = connectorTools(testEnv);
    assert.ok(tools);

    const personalId = randomUUID();
    const otherId = randomUUID();
    const teamId = randomUUID();
    await db.insert(tables.connection).values([
      {
        id: personalId,
        organizationId: orgId,
        provider: "linear",
        accountLabel: "Tom Private Linear",
        status: "active",
        connectedByUserId: adminUserId,
        connectedAccountId: `ca_${personalId.slice(0, 8)}`,
        remoteProjectId: "proj-test",
        providerConfigId: "pc_linear",
        ownerMemberId: adminMemberId,
        remoteUserId: `ru_${personalId.slice(0, 8)}`,
      },
      {
        id: otherId, organizationId: orgId, provider: "linear", accountLabel: "mia-private@example.test",
        status: "active", connectedByUserId: memberUserId, connectedAccountId: "ca_mia", remoteProjectId: "proj-test",
        providerConfigId: "pc_linear", ownerMemberId: regularMemberId, remoteUserId: regularMemberId,
      },
      {
        id: teamId,
        organizationId: orgId,
        provider: "linear",
        accountLabel: "Team Shared Linear",
        status: "active",
        connectedByUserId: adminUserId,
        connectedAccountId: `ca_${teamId.slice(0, 8)}`,
        remoteProjectId: "proj-test",
        providerConfigId: "pc_linear",
        ownerMemberId: null,
        remoteUserId: `ru_${teamId.slice(0, 8)}`,
      },
    ]);

    const makeSlackCtx = (slackThreadId: string, finishedToken?: string) => {
      const auth = memberAuth("waka-slack", { orgId, userId: adminUserId, memberId: adminMemberId }, attrs(slackThreadId));
      return {
        callId: `call-${randomUUID()}`,
        abortSignal: new AbortController().signal,
        session: { id: randomUUID(), auth: { current: auth, initiator: auth } },
        async getToken() {
          return finishedToken ? { token: finishedToken } : { token: null };
        },
      } as unknown as ToolContext;
    };

    const shared = makeSlackCtx("C123:1700.1");
    const read = { actionId: action.actionId };
    const searched = await tools.connector_search_actions.execute({ q: "issues" }, shared);
    assert.ok("actions" in searched);
    assert.deepEqual(new Set(searched.actions[0].accounts), new Set([
      { scope: "personal", status: "active" }, { name: "Team Shared Linear", scope: "team", status: "active" },
    ]));
    await tools.connector_execute_action.execute(read, shared);
    assert.deepEqual(executed, [`ca_${teamId.slice(0, 8)}`]);
    const own = await tools.connector_connect.execute!({ service: "linear", scope: "personal" }, shared);
    assert.deepEqual(own, { ok: true, status: "already_connected", service: "linear", accounts: [{ scope: "personal", status: "active" }] });
    const connected = await tools.connector_connect.execute!({ service: "linear" }, shared);
    assert.deepEqual(connected, { ok: true, status: "already_connected", service: "linear",
      accounts: [{ name: "Team Shared Linear", scope: "team", status: "active" }] });
    // The same call, resumed after someone picked the team on the page: only the key without a scope holds that sign-in.
    const picked = await tools.connector_connect.execute!({ service: "linear" }, { ...makeSlackCtx("C123:1700.1"),
      getToken: async (_: unknown, options: { authKey: string }) => ({ token: options.authKey.startsWith("connector:linear:choose:new:") ? teamId : null }),
    } as unknown as ToolContext);
    assert.deepEqual(picked, { ok: true, status: "connected", service: "linear", account: "Team Shared Linear", scope: "team" });

    // Shared Slack channel: team connect still reports team account name.
    const sharedTeam = await tools.connector_connect.execute!(
      { service: "linear", scope: "team", language: "zh" },
      makeSlackCtx("C123:1700.1", teamId),
    ) as Record<string, unknown>;
    assert.deepEqual(sharedTeam, { ok: true, status: "connected", service: "linear", account: "Team Shared Linear", scope: "team" });

    // Slack DM: personal connect still reports the requester's personal account name.
    const dmConnected = await tools.connector_connect.execute!(
      { service: "linear", scope: "personal", language: "zh" },
      makeSlackCtx("D123:1700.1", personalId),
    ) as Record<string, unknown>;
    assert.deepEqual(dmConnected, { ok: true, status: "connected", service: "linear", account: "Tom Private Linear", scope: "personal" });

    for (const flag of ["external", "guest", "unavailable"] as const) {
      room[flag] = true;
      if (flag === "external") {
        await assert.rejects(async () => tools.connector_execute_action.execute(read, shared), /No linear account is enabled for external channels/);
        const extSearch = await tools.connector_search_actions.execute({ q: "issues" }, shared) as { actions?: unknown[] };
        assert.deepEqual(extSearch.actions, []);
      } else {
        await assert.rejects(async () => tools.connector_execute_action.execute(read, shared), /unavailable/);
        await assert.rejects(async () => tools.connector_search_actions.execute({ q: "issues" }, shared), /unavailable/);
      }
      assert.equal(executed.length, 1);
      await assert.rejects(async () => tools.connector_connect.execute!({ service: "linear", scope: "team" }, shared), /unavailable/);
      room[flag] = false;
    }

    const query = { ...read, scope: "personal" as const, language: "en" as const };
    const tool = tools.connector_execute_action;
    const approval = tool.approval as {
      request(arg: unknown): Promise<unknown>;
      prompt(arg: unknown): string;
      response(arg: unknown): Promise<{ status: string }>;
    };
    const tom = shared.session.auth.current!;
    const mia = memberAuth("waka-slack", { orgId, userId: memberUserId, memberId: regularMemberId }, attrs("C123:1700.1", "UOTHER"));
    const session = { id: shared.session.id, auth: { current: tom, initiator: tom } };
    const ctx = { ...shared, session } as ToolContext;
    for (const speaker of [tom, mia]) {
      session.auth.current = speaker;
      const signIn = { ...ctx, async getToken(_provider: unknown, options: { authKey: string }) {
        assert.ok(options.authKey.startsWith("connector:stripe:choose:new:"));
        throw new Error("STOP_BEFORE_OAUTH");
      } } as ToolContext;
      await assert.rejects(async () => tools.connector_connect.execute!({ service: "stripe" }, signIn), /STOP_BEFORE_OAUTH/);
    }
    // Only a new account that can be the speaker's own tells the page that its results go to the room.
    process.env.CHANNEL_SECRET_KEY ||= testEnv.CHANNEL_SECRET_KEY;
    const roomOf = async (input: { service: string; scope?: "personal" | "team"; account?: string }, context: ToolContext) => {
      let url = "";
      await assert.rejects(async () => tools.connector_connect.execute!(input, { ...context, async getToken(provider: ReturnType<typeof connectorSignIn>) {
        const started = await provider.startAuthorization({ principal: { type: "user", id: context.session.auth.current!.principalId, issuer: "waka" }, callbackUrl: "https://waka.example.test/eve/callback" } as never);
        url = started.challenge.url!;
        throw new Error("STOP_BEFORE_OAUTH");
      } } as unknown as ToolContext), /STOP_BEFORE_OAUTH/);
      return openConnectLink(new URL(url).pathname.split("/").at(-1)!)!.roomSession;
    };
    session.auth.current = tom;
    assert.equal(await roomOf({ service: "stripe" }, ctx), session.id);
    assert.equal(await roomOf({ service: "stripe", scope: "personal" }, ctx), session.id);
    assert.equal(await roomOf({ service: "stripe", scope: "team" }, ctx), undefined);
    assert.equal(await roomOf({ service: "stripe" }, makeSlackCtx("D123:1700.1")), undefined, "a direct message");
    await db.update(tables.connection).set({ status: "expired" }).where(eq(tables.connection.id, personalId));
    assert.equal(await roomOf({ service: "linear", scope: "personal" }, ctx), undefined, "a reconnect");
    await db.update(tables.connection).set({ status: "active" }).where(eq(tables.connection.id, personalId));
    session.auth.current = tom;
    const review = (toolInput: object = query) => {
      const callId = randomUUID();
      const request = { callId, toolInput, principal: session.auth.current };
      return {
        ask: () => approval.request({ ...ctx, ...request }),
        prompt: () => approval.prompt({ callId, input: toolInput }),
        answer: (decision: "approve" | "deny", principal = session.auth.current) =>
          approval.response({ session, request, response: { decision, principal } }),
        run: async () => tool.execute(toolInput as typeof query, { ...ctx, callId, approval: { responder: request.principal } } as ToolContext),
      };
    };
    await setConnectionToolPolicy({ connectionId: personalId, actionId: read.actionId, mode: "auto", updatedByUserId: adminUserId });
    await contextStorage.run(new ContextContainer(), async () => {
      const declined = review();
      assert.equal(await declined.ask(), "user-approval");
      assert.match(declined.prompt(), /your own Linear account.*Everyone in this channel/);
      assert.doesNotMatch(declined.prompt(), /Tom Private|mia-private/);
      assert.equal((await declined.answer("approve", mia)).status, "rejected");
      assert.equal((await declined.answer("deny")).status, "allowed");
      await assert.rejects(declined.run, /fresh approval/);
      await assert.rejects(async () => tool.execute(query, ctx), /requires approval/);
      assert.equal(executed.length, 1);

      const first = review();
      assert.equal(await first.ask(), "user-approval");
      await first.answer("approve");
      assert.doesNotMatch(JSON.stringify(await first.run()), /Tom Private/);
      assert.equal(await review().ask(), "not-applicable");
      await tool.execute(query, ctx);
      session.auth.current = mia;
      const denied = await review({ ...query, account: "Tom Private Linear" }).ask();
      assert.match(JSON.stringify(denied), /denied/);
      assert.doesNotMatch(JSON.stringify(denied), /Tom Private|mia-private/);
      const second = review();
      assert.equal(await second.ask(), "user-approval");
      await second.answer("approve");
      await second.run();
      assert.deepEqual(executed.slice(1), [`ca_${personalId.slice(0, 8)}`, `ca_${personalId.slice(0, 8)}`, "ca_mia"]);

      await db.insert(tables.connectionMemberAccess).values({ organizationId: orgId, connectionId: personalId, memberId: regularMemberId });
      const choices = await review().ask();
      assert.match(JSON.stringify(choices), /Tom Private/);
      assert.match(JSON.stringify(choices), /mia-private/);
      const borrowed = review({ ...query, account: "Tom Private Linear" });
      assert.equal(await borrowed.ask(), "user-approval");
      assert.match(borrowed.prompt(), /shared by Tom Admin/);
      assert.doesNotMatch(borrowed.prompt(), /Tom Private/);
      await borrowed.answer("approve");
      await borrowed.run();
      assert.equal(executed.at(-1), `ca_${personalId.slice(0, 8)}`);
    });
    await contextStorage.run(new ContextContainer(), async () => {
      await db.delete(tables.connectionMemberAccess).where(eq(tables.connectionMemberAccess.organizationId, orgId));
      const stale = review();
      await db.update(tables.slackConnection).set({ allowTeamAccountsInChannels: false }).where(eq(tables.slackConnection.organizationId, orgId));
      const found = await tools.connector_search_actions.execute({ q: "issues" }, ctx);
      assert.ok("actions" in found);
      assert.ok(found.actions[0].accounts.some((a: { scope: string }) => a.scope === "team"));
      assert.equal(await stale.ask(), "user-approval");
      await stale.answer("approve");
      await db.delete(tables.connection).where(eq(tables.connection.id, otherId));
      await assert.rejects(stale.run, /changed/);
      assert.equal(executed.length, 5);
    });
  });
});
