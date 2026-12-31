// AIsa Ads in web chat: another team's ad connection is refused without a card, and a new campaign waits for the
// requester's approval card (platform, budget, paused delivery) before it is created paused with the spend confirmation.
import { once } from "node:events";
import { createServer } from "node:http";

import { test } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const AISA_KEY = "e2e-fake-aisa-key";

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

const connectionParam = { name: "connectionId", in: "query", required: true, schema: { type: "string" } };
const openapi = {
  openapi: "3.1.0",
  paths: {
    "/apis/v1/ads/campaigns": {
      get: {
        operationId: "listCampaigns", summary: "List campaigns", parameters: [connectionParam],
        "x-aisa-capabilities": { required_scope: "ads:read" },
      },
      post: {
        operationId: "createCampaign", summary: "Create a campaign", parameters: [connectionParam],
        "x-aisa-capabilities": { required_scope: "ads:spend" },
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object", required: ["name"],
                properties: {
                  adAccountId: { type: "string" }, name: { type: "string" },
                  budgetAmount: { type: "number" }, budgetType: { type: "string", enum: ["daily", "lifetime"] },
                  status: { type: "string", enum: ["ACTIVE", "PAUSED"], default: "PAUSED" },
                },
              },
            },
          },
        },
      },
    },
  },
};

const INTRO = "Hi, I'm Setall.";
const CREATE = { adAccountId: "act_1", name: "Winter Sale", budgetAmount: 50, budgetType: "daily" };

test("web: ads changes stay inside the team's ad connections and wait for the requester's approval card", async (t) => {
  const admin = await t.user("Ada Admin");
  const team = await t.team(admin, "Ads Team");

  const profiles = [
    { id: "prf_team", name: `waka-org-${team.id}`, isDefault: false, createdAt: "2026-01-01T00:00:00Z" },
    { id: "prf_other", name: "waka-org-another-team", isDefault: false, createdAt: "2026-01-01T00:00:00Z" },
  ];
  const connections = new Map([
    ["adc_TEAM1", { id: "adc_TEAM1", platform: "meta", profileId: "prf_team", displayName: "Acme Store", status: "active" }],
    ["adc_OTHER1", { id: "adc_OTHER1", platform: "meta", profileId: "prf_other", displayName: "Rival Shop", status: "active" }],
  ]);
  const adsCalls = [];

  const fake = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const body = raw ? JSON.parse(raw) : undefined;
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const json = (status, value) => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));

    if (req.method === "GET" && url.pathname === "/v1/models/catalog") {
      return json(200, {
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      });
    }
    if (url.pathname === "/info/openapi/aisa-ads.json") return json(200, openapi);
    if (url.pathname.startsWith("/apis/")) {
      adsCalls.push({ method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers, body });
      if (req.headers.authorization !== `Bearer ${AISA_KEY}`) return json(401, { error: { code: "unauthorized", message: "Invalid key." } });
      if (url.pathname === "/apis/v1/social/profiles") return json(200, { data: profiles, nextCursor: null });
      const id = url.pathname.match(/^\/apis\/v1\/ads\/connections\/([^/]+)$/)?.[1];
      if (id) return connections.has(id) ? json(200, connections.get(id)) : json(404, { error: { code: "not_found", message: "No such connection." } });
      if (url.pathname === "/apis/v1/ads/accounts") {
        return json(200, { accounts: [{ id: "act_1", name: "Main account", currency: "USD", timezoneName: "America/New_York" }] });
      }
      if (req.method === "POST" && url.pathname === "/apis/v1/ads/campaigns") {
        if (req.headers["x-aisa-confirm"] !== "spend") return json(409, { error: { code: "confirmation_required", message: "Send X-Aisa-Confirm: spend." } });
        return json(201, { id: "cmp_e2e", name: body?.name, status: body?.status });
      }
      if (req.method === "GET" && url.pathname === "/apis/v1/ads/campaigns") return json(200, { data: [] });
      return json(404, { error: { code: "not_found", message: "No route." } });
    }
    if (req.method !== "POST" || !url.pathname.endsWith("/language-model")) return void res.writeHead(404).end();

    const said = lastUserText(body.prompt);
    res.setHeader("content-type", "text/event-stream");
    if (said.includes("opened web chat with you for the first time")) return void res.end(reply("intro", INTRO));

    if (said.includes("#e2e ads foreign")) {
      if (!hasToolResult(body.prompt, "ads-foreign")) {
        return void res.end(toolCall("ads-foreign", "integration_execute", { actionId: "ads:listCampaigns", targetId: "adc_OTHER1", language: "en" }));
      }
      const out = toolResultText(body.prompt, "ads-foreign");
      return void res.end(reply("foreign-done", out.includes("not one of this team's") ? "That ad account is not connected to this team." : `Unexpected: ${out}`));
    }

    if (said.includes("#e2e ads create")) {
      if (!hasToolResult(body.prompt, "ads-create")) {
        return void res.end(toolCall("ads-create", "integration_execute", { actionId: "ads:createCampaign", targetId: "adc_TEAM1", language: "en", body: CREATE }));
      }
      const out = toolResultText(body.prompt, "ads-create");
      return void res.end(reply("create-done", /delivery\\*"\s*:\s*\\*"paused/.test(out) ? "Winter Sale was created paused." : `Unexpected: ${out}`));
    }

    res.end(reply("echo", `echo: ${said}`));
  }).listen(0, "127.0.0.1");
  await once(fake, "listening");
  const fakeOrigin = `http://127.0.0.1:${fake.address().port}`;

  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-ads", {
      ...stackEnv,
      WAKA_E2E_GATEWAY_ORIGIN: fakeOrigin,
      WAKA_MODEL: modelId,
      AI_GATEWAY_API_KEY: "test-gateway-key",
      WAKA_E2E_BASE_SANDBOX: "1",
      AISA_API_KEY: AISA_KEY,
      AISA_API_URL: fakeOrigin,
      AISA_MCP_URL: fakeOrigin,
      RESEND_API_KEY: "",
    }, { cleanEnv: true });

    const page = await t.page(admin);
    await page.goto(web.url + "/chat");
    const replies = page.locator(".is-assistant");
    await replies.filter({ hasText: INTRO }).waitFor({ timeout: 90_000 });
    const input = page.getByRole("textbox", { name: "Message Setall" });
    const campaignPosts = () => adsCalls.filter((call) => call.method === "POST" && call.path === "/apis/v1/ads/campaigns");

    // 1. Another team's connection is refused before any card or campaign request.
    await input.fill("#e2e ads foreign: list the campaigns on that account");
    await input.press("Enter");
    // Eve holds a new session's second message until its sandbox is ready, and the first sandbox of a run builds its image.
    await replies.filter({ hasText: "That ad account is not connected to this team." }).waitFor({ timeout: 150_000 });
    t.assert.equal(await page.locator('[data-slot="chat-approval-choices"]').count(), 0);
    t.assert.equal(adsCalls.filter((call) => call.path === "/apis/v1/ads/campaigns").length, 0);

    // 2. A new campaign shows the approval card and sends nothing until the requester approves.
    await input.fill("#e2e ads create: a Meta campaign for Winter Sale with $50/day");
    await input.press("Enter");
    await page.getByText("Run this change on Meta Ads (Acme Store)?").waitFor({ timeout: 60_000 });
    for (const line of ["Budget: 50 USD per day", "Created paused: nothing is delivered or charged until it is turned on."]) {
      await page.getByText(line).waitFor({ timeout: 10_000 });
    }
    await t.screenshot(page, "ads-approval-card", { caption: "The approval card names Meta Ads and the ad account, shows the daily budget in USD and says the campaign is created paused." });
    t.assert.equal(campaignPosts().length, 0);

    await page.locator('[data-slot="chat-approval-choices"] button[data-option-tone="primary"]').first().click();
    await replies.filter({ hasText: "Winter Sale was created paused." }).waitFor({ timeout: 60_000 });
    await t.screenshot(page, "ads-created-paused", { caption: "After Approve, the campaign is created paused and Setall confirms it in chat." });

    const posts = campaignPosts();
    t.assert.equal(posts.length, 1);
    t.assert.equal(posts[0].query.get("connectionId"), "adc_TEAM1");
    t.assert.equal(posts[0].headers["x-aisa-confirm"], "spend");
    t.assert.deepEqual(posts[0].body, { ...CREATE, status: "PAUSED" });
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    fake.closeAllConnections();
    await new Promise((resolve) => fake.close(resolve));
  }
}, { timeout: 300_000 });
