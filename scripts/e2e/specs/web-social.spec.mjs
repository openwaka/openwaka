// AIsa Social in web chat: a post to another team's account is refused without a card, a scheduled post waits for the
// requester's approval card (accounts, text, media, time and price) before it is sent with the team's profile and the
// approved price cap and holds its price in credits, and an account that a team admin connects from the chat carries the turn on by itself.
import { once } from "node:events";
import { createServer } from "node:http";

import { test } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.6";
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

const pricing = {
  kind: "metered_event", meter: "social.post.published",
  description: "Each platform target is charged separately, only once it is published: an X post costs $0.015, or $0.200 when its effective text contains a URL; " +
    "a post on any other platform costs $0.01. Draft creation is free.",
};
const openapi = {
  openapi: "3.1.0",
  paths: {
    "/apis/v1/social/posts": {
      get: {
        operationId: "listPosts", summary: "List posts", parameters: [{ name: "profileId", in: "query", schema: { type: "string" } }],
        "x-aisa-capabilities": { required_scope: "social:read" }, "x-aisa-pricing": { kind: "no_customer_charge" },
      },
      post: {
        operationId: "createPost", summary: "Create a post",
        "x-aisa-capabilities": { capability: "social.posts.create@1", required_scope: "social:draft" }, "x-aisa-pricing": pricing,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  content: { type: "string" }, publishNow: { type: "boolean" }, isDraft: { type: "boolean" },
                  scheduledFor: { type: "string" }, timezone: { type: "string" }, profileId: { type: "string" },
                  mediaItems: { type: "array", items: { type: "object", properties: { url: { type: "string" }, type: { type: "string" } } } },
                  platforms: { type: "array", items: { type: "object", properties: { accountId: { type: "string" }, platform: { type: "string" }, platformSpecificData: { type: "object" } } } },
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
const SCHEDULE = {
  content: "Holiday sale starts Friday", mediaItems: [{ url: "https://cdn.example.test/holiday_front.png", type: "image" }, { url: "https://cdn.example.test/holiday_back.png", type: "image" }],
  scheduledFor: "2026-12-24T09:00:00", timezone: "America/New_York",
  platforms: [{ accountId: "acc_TEAMX1", platform: "twitter" }, { accountId: "acc_TEAMLI1", platform: "linkedin", platformSpecificData: { firstComment: "Opening hours: acme.example/sale", geoRestriction: { countries: ["US", "CA"] } } }],
};

test("web: social posts stay inside the team's accounts and wait for the requester's approval card", async (t) => {
  const admin = await t.user("Ada Admin");
  const team = await t.team(admin, "Social Team");

  const profiles = [
    { id: "prf_team", name: `waka-org-${team.id}`, isDefault: false, createdAt: "2026-01-01T00:00:00Z" },
    { id: "prf_other", name: "waka-org-another-team", isDefault: false, createdAt: "2026-01-01T00:00:00Z" },
  ];
  const accounts = [
    { id: "acc_TEAMX1", platform: "twitter", profileId: "prf_team", displayName: "Acme", username: "acme", status: "active" },
    { id: "acc_TEAMLI1", platform: "linkedin", profileId: "prf_team", displayName: "Acme Inc", username: null, status: "active" },
    { id: "acc_OTHERX1", platform: "twitter", profileId: "prf_other", displayName: "Rival", username: "rival", status: "active" },
  ];
  const socialCalls = [];
  const SIGN_IN = "https://connect.example.test/s/cs_e2e";
  let signIn = { id: "cs_e2e", state: "pending" };

  const fake = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const body = raw ? JSON.parse(raw) : undefined;
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const json = (status, value) => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));

    if (req.method === "GET" && url.pathname === "/v1/models/catalog") {
      return json(200, {
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.6", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      });
    }
    if (url.pathname === "/info/openapi/aisa-social.json") return json(200, openapi);
    if (url.pathname.startsWith("/apis/")) {
      socialCalls.push({ method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers, body });
      if (req.headers.authorization !== `Bearer ${AISA_KEY}`) return json(401, { error: { code: "unauthorized", message: "Invalid key." } });
      if (url.pathname === "/apis/v1/social/profiles") return json(200, { data: profiles, nextCursor: null });
      // Every team's accounts come back, so Waka must filter by the team's profile itself.
      if (url.pathname === "/apis/v1/social/accounts") return json(200, { data: accounts, nextCursor: null });
      if (req.method === "POST" && url.pathname === "/apis/v1/social/posts" && req.headers["x-aisa-cost-mode"] === "quote") return json(200, { estimated_cost_micros_usd: 25_000 });
      if (req.method === "POST" && url.pathname === "/apis/v1/social/posts") {
        return json(201, { id: "pst_E2E1", status: "scheduled", ...body, platforms: body.platforms.map((item) => ({ ...item, status: "scheduled" })) });
      }
      if (req.method === "GET" && url.pathname === "/apis/v1/social/connect/twitter") {
        return json(200, { authUrl: SIGN_IN, connectSessionId: "cs_e2e", expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() });
      }
      if (url.pathname === "/apis/v1/social/connect/sessions/cs_e2e") return json(200, signIn);
      return json(404, { error: { code: "not_found", message: "No route." } });
    }
    if (req.method !== "POST" || !url.pathname.endsWith("/language-model")) return void res.writeHead(404).end();

    const said = lastUserText(body.prompt);
    res.setHeader("content-type", "text/event-stream");
    if (said.includes("opened web chat with you for the first time")) return void res.end(reply("intro", INTRO));

    if (said.includes("#e2e social foreign")) {
      if (!hasToolResult(body.prompt, "social-foreign")) {
        return void res.end(toolCall("social-foreign", "integration_execute", {
          actionId: "social:createPost", language: "en", body: { content: "Rival sale", publishNow: true, platforms: [{ accountId: "acc_OTHERX1" }] },
        }));
      }
      const out = toolResultText(body.prompt, "social-foreign");
      return void res.end(reply("foreign-done", out.includes("not one of this team's") ? "That account is not connected to this team." : `Unexpected: ${out}`));
    }

    if (said.includes("#e2e social schedule")) {
      if (!hasToolResult(body.prompt, "social-schedule")) {
        return void res.end(toolCall("social-schedule", "integration_execute", { actionId: "social:createPost", language: "en", body: SCHEDULE }));
      }
      const out = toolResultText(body.prompt, "social-schedule");
      return void res.end(reply("schedule-done", out.includes("pst_E2E1") ? "Scheduled for Dec 24, 9:00 New York time on X and LinkedIn." : `Unexpected: ${out}`));
    }

    // The resumed turn's last user message is the current time, so its tool result is what says where it is.
    const resumed = hasToolResult(body.prompt, "social-connect");
    if (resumed || said.includes("#e2e social connect")) {
      if (!resumed) return void res.end(toolCall("social-connect", "integration_connect", { action: "connect", source: "social", platform: "twitter" }));
      const out = toolResultText(body.prompt, "social-connect");
      return void res.end(reply("connect-done", out.includes("acc_NEWX1") ? "X @acme_news is connected. Here is the first draft for it." : `Unexpected: ${out}`));
    }

    res.end(reply("echo", `echo: ${said}`));
  }).listen(0, "127.0.0.1");
  await once(fake, "listening");
  const fakeOrigin = `http://127.0.0.1:${fake.address().port}`;

  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-social", {
      ...stackEnv,
      WAKA_E2E_GATEWAY_ORIGIN: fakeOrigin,
      WAKA_MODEL: modelId,
      AI_GATEWAY_API_KEY: "test-gateway-key",
      WAKA_E2E_BASE_SANDBOX: "1",
      WAKA_BILLING: "1",
      WAKA_CREDIT_MARKUP: "1.25",
      AISA_API_KEY: AISA_KEY,
      AISA_API_URL: fakeOrigin,
      AISA_MCP_URL: fakeOrigin,
      RESEND_API_KEY: "",
    }, { cleanEnv: true });

    const page = await t.page(admin, { viewport: { width: 1280, height: 900 } });
    await page.goto(web.url + "/chat");
    const replies = page.locator(".is-assistant");
    await replies.filter({ hasText: INTRO }).waitFor({ timeout: 90_000 });
    const input = page.getByRole("textbox", { name: "Message Setall" });
    const postCalls = () => socialCalls.filter((call) => call.method === "POST" && call.path === "/apis/v1/social/posts" && !call.headers["x-aisa-cost-mode"]);
    const showAtBottom = (locator) => locator.evaluate((element) => element.scrollIntoView({ block: "end", behavior: "instant" }));

    // 1. A post to another team's account is refused before any card or post request.
    await input.fill("#e2e social foreign: post our sale on that X account");
    await input.press("Enter");
    await replies.filter({ hasText: "That account is not connected to this team." }).waitFor({ timeout: 60_000 });
    t.assert.equal(await page.locator('[data-slot="chat-approval-choices"]').count(), 0);
    t.assert.equal(postCalls().length, 0);

    // 2. A scheduled post shows the approval card and sends nothing until the requester approves.
    await input.fill("#e2e social schedule: our holiday sale post on X and LinkedIn for Dec 24 at 9am New York time");
    await input.press("Enter");
    await page.getByText("Schedule this post?").waitFor({ timeout: 60_000 });
    for (const line of [
      "Accounts: X @acme, LinkedIn Acme Inc", "Text: \"Holiday sale starts Friday\"",
      "Text on LinkedIn (firstComment): \"Opening hours: acme.example/sale\"", "Details on LinkedIn: geoRestriction.countries US / CA",
      "Media: 2 files: 1 https://cdn.example.test/holiday_front.png (type image), 2 https://cdn.example.test/holiday_back.png (type image)",
      "When: Thursday, December 24, 2026 at 9:00 AM (America/New_York)", "Price: up to 13 credits, taken from your team's credits per platform once published",
    ]) {
      await page.getByText(line).waitFor({ timeout: 10_000 });
    }
    await showAtBottom(page.locator('[data-slot="chat-approval-choices"]').first());
    await t.screenshot(page, "social-approval-card", { caption: "The approval card names the X and LinkedIn accounts and shows the text, LinkedIn's first comment and options, a link to each image, the time with its time zone and the most it can cost the team in credits." });
    t.assert.equal(postCalls().length, 0);

    await page.locator('[data-slot="chat-approval-choices"] button[data-option-tone="primary"]').first().click();
    const scheduled = replies.filter({ hasText: "Scheduled for Dec 24, 9:00 New York time on X and LinkedIn." });
    await scheduled.waitFor({ timeout: 60_000 });
    await showAtBottom(scheduled);
    await t.screenshot(page, "social-scheduled", { caption: "After Approve, the post is scheduled under the team's profile and Setall confirms it in chat." });

    const posts = postCalls();
    t.assert.equal(posts.length, 1);
    t.assert.deepEqual(posts[0].body, { ...SCHEDULE, profileId: "prf_team" });
    t.assert.equal(posts[0].headers["x-aisa-max-price-usd"], "0.025");
    t.assert.equal(posts[0].headers["idempotency-key"], undefined);

    // The price stays on hold until the post is out, and Billing says so.
    t.assert.deepEqual(await t.query('SELECT "jobId", "heldMicros"::int AS held, status FROM aisa_async_job WHERE "organizationId" = $1', [team.id]), [{ jobId: "pst_E2E1", held: 25_000, status: "pending" }]);
    const billing = await t.page(admin, { viewport: { width: 1280, height: 900 } });
    await billing.goto(web.url + "/billing");
    await billing.getByText(/^You can use \S+ now\. The rest is on hold for work still running, such as a video, or for scheduled posts\.$/).waitFor({ timeout: 60_000 });
    await t.screenshot(billing, "social-credits-on-hold", { caption: "The scheduled post holds its price: Billing shows what the team can use now." });
    const spendable = (await billing.getByText(/^You can use \S+ now\./).innerText()).match(/^You can use (\S+) now\./)?.[1];
    t.assert.ok(spendable);
    await billing.getByRole("button", { name: "Account menu", exact: true }).click();
    const menu = billing.getByRole("menu", { name: "Account menu" });
    const credits = menu.getByRole("menuitem", { name: /^Available credits/ });
    await credits.getByText(spendable, { exact: true }).waitFor();
    await t.screenshot(billing, "social-credits-menu", { caption: "The account menu and Billing agree on the credits available while the post is scheduled." });
    await billing.close();

    // 3. A team admin connects an account under the team's profile. The page they approve it on never comes back to Waka.
    // The link redirects there, and Playwright does not route redirect hops. So the first request follows Waka's own hops itself.
    let approvePage = "";
    await page.context().route("**/connect/*", async (route) => {
      let hop = route.request().url();
      if (hop.endsWith("/icon") || hop.includes("/done")) return route.continue();
      while (hop.startsWith(web.url)) {
        const res = await page.request.get(hop, { maxRedirects: 0, headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } });
        t.assert.ok(res.headers().location, `expected a redirect from ${new URL(hop).pathname.split("/").slice(0, 3).join("/")}, got ${res.status()}`);
        hop = new URL(res.headers().location, hop).href;
      }
      approvePage = hop;
      await route.fulfill({ contentType: "text/html", body: "<h1>Allow access to X?</h1>" });
    });
    await input.fill("#e2e social connect: connect our X account and draft a first post for it");
    await input.press("Enter");
    const card = page.locator('[data-slot="chat-sign-in-card"][data-state="open"]');
    await card.waitFor({ timeout: 60_000 });
    // The fake catalog has no X, so the card falls back to its first letter.
    await card.getByText("X", { exact: true }).waitFor({ timeout: 30_000 });
    const center = () => card.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await center();
    await t.screenshot(page, "social-connect-card", { caption: "Asked in chat, X gets the same connect button as any other service, with what to check first." });
    await page.setViewportSize({ width: 390, height: 844 });
    await center();
    await t.screenshot(page, "social-connect-card-mobile", { caption: "The same card on a phone.", fullPage: false });
    await page.setViewportSize({ width: 1280, height: 900 });
    const opened = page.context().waitForEvent("page");
    await card.getByRole("link").click();
    const platform = await opened;
    await platform.getByRole("heading", { name: "Allow access to X?" }).waitFor({ timeout: 30_000 });
    t.assert.equal(approvePage, SIGN_IN);
    await platform.close();
    accounts.push({ id: "acc_NEWX1", platform: "twitter", profileId: "prf_team", displayName: "Acme News", username: "acme_news", status: "active" });
    signIn = { id: "cs_e2e", state: "completed", accountId: "acc_NEWX1", profileId: "prf_team" };
    const connected = replies.filter({ hasText: "X @acme_news is connected." });
    await connected.waitFor({ timeout: 60_000 });
    await showAtBottom(connected);
    await t.screenshot(page, "social-connected", { caption: "Approved on the platform and the tab closed: the chat goes on by itself." });
    const connect = socialCalls.filter((call) => call.path === "/apis/v1/social/connect/twitter");
    t.assert.equal(connect.length, 1);
    t.assert.equal(connect[0].query.get("profileId"), "prf_team");
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    fake.closeAllConnections();
    await new Promise((resolve) => fake.close(resolve));
  }
}, { timeout: 300_000 });
