// In-chat third-party connector disconnect with confirmation card, personal vs team permissions, and remote revocation.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { test } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";

const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const finish = (toolCalls) => ({
  type: "finish",
  finishReason: { unified: toolCalls ? "tool-calls" : "stop" },
  providerMetadata: { gateway: { cost: "0.000080" } },
  usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
});
const reply = (id, text) => sse({ type: "text-start", id }) + sse({ type: "text-delta", id, delta: text }) + sse({ type: "text-end", id }) + sse(finish(false));
const toolCall = (id, name, input) => sse({ type: "tool-call", toolCallId: id, toolName: name, input: JSON.stringify(input) }) + sse(finish(true));

function lastUserText(prompt) {
  const user = prompt.filter((m) => m.role === "user").at(-1);
  const content = Array.isArray(user?.content) ? user.content : [{ type: "text", text: String(user?.content ?? "") }];
  return content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
}

function toolResultText(prompt, toolCallId) {
  for (const message of prompt) {
    if (message.role !== "tool") continue;
    for (const part of message.content) {
      if (part.toolCallId === toolCallId) return JSON.stringify(part.output ?? part);
    }
  }
  return "";
}

function hasToolResult(prompt, toolCallId) {
  return prompt.some((m) => m.role === "tool" && m.content.some((p) => p.toolCallId === toolCallId));
}

const INTRO = "Hi, I'm Setall.";

test("web: disconnect_connector requires confirmation, restricts team disconnects to admins, and revokes remote auth", async (t) => {
  const admin = await t.user("Tom Admin");
  const team = await t.team(admin, "Disconnect Team");
  const member = await t.member(admin, team, "Mia Member");

  const [memberRow] = await t.query(
    `SELECT m.id AS "memberId", u.id AS "userId" FROM member m JOIN "user" u ON u.id = m."userId" WHERE m."organizationId" = $1 AND u.email = $2`,
    [team.id, member.email],
  );
  const [adminRow] = await t.query(
    `SELECT u.id AS "userId" FROM "user" u WHERE u.email = $1`,
    [admin.email],
  );
  t.assert.ok(memberRow?.memberId && memberRow?.userId && adminRow?.userId);

  const personalConnId = randomUUID();
  const teamConnId = randomUUID();
  await t.query(
    `INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId", "connectedAccountId", "remoteProjectId", "providerConfigId", "ownerMemberId", "remoteUserId", "updatedAt")
     VALUES ($1, $2, 'linear', 'Mia Personal', 'active', $3, 'ca_e2e_mia', 'proj-e2e', 'pc_linear', $4, 'ru_mia', now()),
            ($5, $2, 'linear', 'Team Linear', 'active', $6, 'ca_e2e_team', 'proj-e2e', 'pc_linear', NULL, 'ru_team', now())`,
    [personalConnId, team.id, memberRow.userId, memberRow.memberId, teamConnId, adminRow.userId],
  );

  const revoked = [];
  const fake = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const input = raw ? JSON.parse(raw) : {};
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (req.method === "GET" && url.pathname === "/v1/models/catalog") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/providers/linear") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        success: true,
        data: {
          service: "linear",
          displayName: "Linear",
          authTypes: ["oauth"],
          categories: [],
          oauthClientConfig: null,
          apiKeyConfig: null,
          customCredentialConfig: null,
        },
      }));
      return;
    }
    if (req.method === "DELETE" && url.pathname.startsWith("/v1/saas/connected-accounts/")) {
      revoked.push(decodeURIComponent(url.pathname.split("/").at(-1) ?? ""));
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ success: true, data: { deleted: true } }));
      return;
    }
    if (req.method !== "POST" || !url.pathname.endsWith("/language-model")) return void res.writeHead(404).end();

    const said = lastUserText(input.prompt);
    res.setHeader("content-type", "text/event-stream");

    if (said.includes("opened web chat with you for the first time")) return void res.end(reply("intro", INTRO));

    if (said.includes("Disconnect team Linear")) {
      const callId = said.includes("as member") ? "disc-team-member" : "disc-team-admin";
      if (!hasToolResult(input.prompt, callId)) {
        return void res.end(toolCall(callId, "integration_connect", { action: "disconnect", source: "oomol", service: "linear", account: "Team Linear", scope: "team", language: "en" }));
      }
      const out = toolResultText(input.prompt, callId);
      if (out.includes("Only a team admin")) {
        return void res.end(reply("team-denied", "Only a team admin can disconnect Team Linear."));
      }
      return void res.end(reply("team-done", out.includes('"status":"disconnected"') ? "Team Linear has been disconnected." : `Unexpected: ${out}`));
    }

    if (said.includes("Disconnect my personal Linear")) {
      if (!hasToolResult(input.prompt, "disc-personal")) {
        return void res.end(toolCall("disc-personal", "integration_connect", { action: "disconnect", source: "oomol", service: "linear", account: "Mia Personal", scope: "personal", language: "en" }));
      }
      const out = toolResultText(input.prompt, "disc-personal");
      return void res.end(reply("personal-done", out.includes('"status":"disconnected"') ? "Mia Personal Linear has been disconnected." : `Unexpected: ${out}`));
    }

    res.end(reply("echo", `echo: ${said}`));
  }).listen(0, "127.0.0.1");
  await once(fake, "listening");
  const fakeOrigin = `http://127.0.0.1:${fake.address().port}`;

  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-connector-disconnect", {
      ...stackEnv,
      OOMOL_CONNECTOR_BASE_URL: fakeOrigin,
      OOMOL_PERSONAL_API_KEY: "team-key-e2e",
      OOMOL_PROJECT_ID: "proj-e2e",
      OOMOL_PROJECT_API_KEY: "proj-key-e2e",
      WAKA_E2E_GATEWAY_ORIGIN: fakeOrigin,
      WAKA_MODEL: modelId,
      AI_GATEWAY_API_KEY: "test-gateway-key",
      WAKA_E2E_BASE_SANDBOX: "1",
      AISA_API_KEY: "",
      RESEND_API_KEY: "",
    }, { cleanEnv: true });

    // 1. Non-admin member: attempting to disconnect team Linear is denied with no approval card and DB stays intact.
    const memberPage = await t.page(member);
    await memberPage.goto(web.url + "/chat");
    const memberReplies = memberPage.locator(".is-assistant");
    await memberReplies.filter({ hasText: INTRO }).waitFor({ timeout: 90_000 });
    const memberInput = memberPage.getByRole("textbox", { name: "Message Setall" });

    await memberInput.fill("Disconnect team Linear (as member)");
    await memberInput.press("Enter");
    await memberReplies.filter({ hasText: "Only a team admin can disconnect Team Linear." }).waitFor({ timeout: 60_000 });
    t.assert.equal(await memberPage.locator('[data-slot="chat-approval-choices"]').count(), 0);
    t.assert.equal((await t.query(`SELECT id FROM connection WHERE id = $1`, [teamConnId])).length, 1);

    // 2. Non-admin member disconnects own personal Linear: confirmation card appears -> Approve -> DB deleted & OOMOL revoked.
    await memberInput.fill("Disconnect my personal Linear");
    await memberInput.press("Enter");
    await memberPage.getByText('Disconnect Linear account "Mia Personal" (personal)?').waitFor({ timeout: 60_000 });
    await t.screenshot(memberPage, "member-personal-disconnect-card", { caption: "Member sees the confirmation card naming Linear, Mia Personal, and personal scope before disconnecting." });
    await memberPage.locator('[data-slot="chat-approval-choices"] button[data-option-tone="primary"]').first().click();
    await memberReplies.filter({ hasText: "Mia Personal Linear has been disconnected." }).waitFor({ timeout: 60_000 });
    await t.screenshot(memberPage, "member-personal-disconnected", { caption: "After clicking Approve, Mia Personal is disconnected and confirmed in chat." });
    t.assert.equal((await t.query(`SELECT id FROM connection WHERE id = $1`, [personalConnId])).length, 0);
    t.assert.ok(revoked.includes("ca_e2e_mia"));

    // 3. Admin disconnects team Linear: confirmation card appears -> Approve -> DB deleted & OOMOL revoked.
    const adminPage = await t.page(admin);
    await adminPage.goto(web.url + "/chat");
    const adminReplies = adminPage.locator(".is-assistant");
    await adminReplies.filter({ hasText: INTRO }).waitFor({ timeout: 90_000 });
    const adminInput = adminPage.getByRole("textbox", { name: "Message Setall" });

    await adminInput.fill("Disconnect team Linear (as admin)");
    await adminInput.press("Enter");
    await adminPage.getByText('Disconnect Linear account "Team Linear" (team)?').waitFor({ timeout: 60_000 });
    await t.screenshot(adminPage, "admin-team-disconnect-card", { caption: "Admin sees the confirmation card naming Linear, Team Linear, and team scope before disconnecting." });
    await adminPage.locator('[data-slot="chat-approval-choices"] button[data-option-tone="primary"]').first().click();
    await adminReplies.filter({ hasText: "Team Linear has been disconnected." }).waitFor({ timeout: 60_000 });
    await t.screenshot(adminPage, "admin-team-disconnected", { caption: "After clicking Approve, Team Linear is disconnected and confirmed in chat." });
    t.assert.equal((await t.query(`SELECT id FROM connection WHERE id = $1`, [teamConnId])).length, 0);
    t.assert.ok(revoked.includes("ca_e2e_team"));

    t.assert.deepEqual(memberPage.errors, []);
    t.assert.deepEqual(adminPage.errors, []);
  } finally {
    await web?.stop();
    fake.closeAllConnections();
    await new Promise((resolve) => fake.close(resolve));
  }
}, { timeout: 300_000 });
