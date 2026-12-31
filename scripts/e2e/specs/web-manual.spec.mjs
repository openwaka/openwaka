import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { startFakeSlack } from "../fake-slack.mjs";
import { test, waitFor } from "../harness.mjs";

const model = "anthropic/claude-sonnet-5.5";
const invalid = "Acme-Secret-Client";
const calls = {
  articles: { action: "get", topics: ["scheduled-tasks", "channel-slack"] },
  invalid: { action: "get", topics: [invalid] },
  mixed: { action: "get", topics: ["memory", "invalid-id"] },
  missingTopics: { action: "get" },
  listWithTopics: { action: "list", topics: ["memory"] },
};
const markers = ["A-Personal-CRM", "OrgA-Billing", "orga-mcp", "orga-audit", "B-Personal-Mail", "OrgC-ERP", "orgc-mcp"];

async function connection(t, organizationId, name, user) {
  const member = user && (await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [organizationId, user.userId]))[0];
  await t.query(`INSERT INTO connection (id,"organizationId",provider,"accountLabel",status,"remoteUserId","ownerMemberId",
    "connectedAccountId","remoteProjectId","providerConfigId","updatedAt") VALUES ($1,$2,'notion',$3,'active',$1,$4,$1,$1,$1,now())`,
    [randomUUID(), organizationId, name, member?.id ?? null]);
}

function stream(res, content, toolCall) {
  const parts = toolCall ? [{ type: "tool-call", ...toolCall }] : [
    { type: "text-start", id: "reply" }, { type: "text-delta", id: "reply", delta: content }, { type: "text-end", id: "reply" },
  ];
  parts.push({ type: "finish", finishReason: { unified: toolCall ? "tool-calls" : "stop" },
    usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } } });
  res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map(p => "data: " + JSON.stringify(p) + "\n\n").join(""));
}

test("manual: validate the catalog, room and account boundaries, and unavailable account data", async t => {
  const owner = await t.user("Manual owner");
  const team = await t.team(owner, "Manual team");
  const peer = await t.member(owner, team, "Manual peer");
  const other = await t.team(await t.user("Other owner"), "Other team");
  const outputs = new Map();
  const descriptors = new Map();
  const receipts = [];
  const slack = await startFakeSlack({ teamId: "TMANUAL", async handleRequest(req, res) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const input = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    const json = value => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.url === "/v1/models/catalog") return json({ models: [{ slug: model, providers: [{ provider: "anthropic",
      providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200000 }] }], providerAliases: {} });
    if (req.url.endsWith("/language-model")) {
      const tag = input.prompt.filter(m => m.role === "user").flatMap(m =>
        [...JSON.stringify(m.content).matchAll(/#e2e-manual-(\w+)/g)].map(match => match[1])).at(-1);
      if (!tag) return stream(res, "Manual welcome");
      const tool = input.tools.find(tool => tool.name === "manual");
      descriptors.set(tag, tool);
      const prior = input.prompt.filter(m => m.role === "tool").flatMap(m => m.content)
        .find(part => part.toolCallId === "manual-" + tag);
      if (prior) {
        outputs.set(tag, prior.output);
        return stream(res, "Manual received " + tag);
      }
      return stream(res, "", { toolName: "manual", toolCallId: "manual-" + tag, input: JSON.stringify(calls[tag] ?? { action: "list" }) });
    }
    if (req.url.endsWith("/users.info")) return json({ ok: true, user: { id: input.user, team_id: "TMANUAL",
      is_restricted: input.user === "UGUEST", profile: { email: owner.email } } });
    if (req.url.endsWith("/users.list")) return json({ ok: true, members: [
      { id: "UBOTAPP", team_id: "TMANUAL", is_bot: true }, { id: "UFORMER", deleted: true },
      { id: "UGUEST", team_id: "TMANUAL", is_restricted: true },
    ] });
    if (req.url.endsWith("/conversations.members")) {
      if (input.channel === "CGUEST" && !input.cursor) return json({ ok: true, members: ["UOWNER"], response_metadata: { next_cursor: "page2" } });
      return json({ ok: true, members: input.channel === "CGUEST" ? ["UGUEST"] : ["UOWNER", "UBOT", "USLACKBOT", "UBOTAPP", "UFORMER"] });
    }
    if (req.url.endsWith("/conversations.list")) return json({ ok: true, channels: [] });
    if (req.url.endsWith("/conversations.info")) {
      if (input.channel === "CUNKNOWN") return json({ ok: false, error: "missing_scope" });
      const dm = input.channel.startsWith("D");
      return json({ ok: true, channel: { id: input.channel, is_im: dm, user: dm ? "UOWNER" : undefined,
        is_channel: !dm, is_private: false, is_shared: input.channel === "CEXTERNAL" } });
    }
    if (/conversations\.(history|replies)$/.test(req.url)) return json({ ok: true, messages: [], has_more: false });
    receipts.push(input);
    return json({ ok: true, channel: input.channel, ts: input.ts || "1796000001.000000", permalink: "https://slack.example.test/thread" });
  } });
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...base } = t.stack.env;
  let web;
  try {
    const origin = slack.env.WAKA_E2E_SLACK_ORIGIN;
    web = await t.stack.startWeb("web-manual", { ...base, ...slack.env, SLACK_API_URL: origin + "/api/",
      WAKA_E2E_GATEWAY_ORIGIN: origin, WAKA_E2E_BASE_SANDBOX: "1", WAKA_MODEL: model,
      AI_GATEWAY_API_KEY: "test-gateway-key" }, { cleanEnv: true });
    const page = await t.page(owner);
    await page.goto(web.url + "/channels");
    await page.getByRole("link", { name: "Add to Slack", exact: true }).click();
    await page.getByRole("link", { name: "Allow", exact: true }).click();
    await page.getByRole("button", { name: "Skip for now" }).click();
    await page.getByText("Connected to E2E Slack", { exact: true }).waitFor();
    await page.waitForURL(web.url + "/channels");
    await page.goto(web.url + "/chat");
    const replies = page.locator(".is-assistant");
    await replies.filter({ hasText: "Manual welcome" }).waitFor({ timeout: 90000 });
    async function chat(tag) {
      const box = page.getByRole("textbox", { name: "Message Setall" });
      await box.fill("#e2e-manual-" + tag);
      await box.press("Enter");
      await replies.filter({ hasText: "Manual received " + tag }).waitFor({ timeout: 90000 });
    }
    async function room(channel, tag) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const ts = timestamp + "." + String(receipts.length + 1).padStart(6, "0");
      const dm = channel.startsWith("D");
      const event = { type: dm ? "message" : "app_mention", user: "UOWNER", channel, channel_type: dm ? "im" : "channel",
        text: (dm ? "" : "<@UBOT> ") + "#e2e-manual-" + tag, ts };
      const body = JSON.stringify({ type: "event_callback", team_id: "TMANUAL", api_app_id: "AE2E", event_id: randomUUID(),
        authorizations: [{ team_id: "TMANUAL", user_id: "UBOT", is_bot: true }], event });
      const signature = createHmac("sha256", slack.env.SLACK_SIGNING_SECRET).update("v0:" + timestamp + ":" + body).digest("hex");
      const res = await fetch(web.url + "/eve/v1/slack", { method: "POST", body, headers: { "content-type": "application/json",
        "x-slack-request-timestamp": timestamp, "x-slack-signature": "v0=" + signature } });
      t.assert.equal(res.status, 200, await res.text());
      await waitFor(() => receipts.some(input => JSON.stringify(input).includes("Manual received " + tag)), { timeout: 90000, message: tag });
    }
    function value(tag) {
      const output = outputs.get(tag);
      t.assert.ok(output, tag + ": missing tool result");
      return typeof output.value === "string" ? JSON.parse(output.value) : output.value;
    }
    await chat("empty");
    const { catalog, liveCapabilities } = value("empty");
    t.assert.equal(liveCapabilities.connectors.status, "ok");
    t.assert.deepEqual(liveCapabilities.connectors.accounts, []);
    t.assert.ok(catalog.some(topic => topic.id === "unsupported-and-boundaries"));
    // The description carries no catalog, so new articles do not grow it; list returns IDs and summaries only, and the IDs
    // stay in the input schema for validation.
    const descriptor = descriptors.get("empty");
    const schema = JSON.stringify({ ...descriptor, description: undefined });
    for (const topic of catalog) {
      t.assert.deepEqual(Object.keys(topic).sort(), ["id", "summary"]);
      t.assert.ok(!descriptor.description.includes(topic.id), topic.id + " is not in the description");
      t.assert.ok(schema.includes(JSON.stringify(topic.id)), topic.id + " is in the input schema");
    }
    t.assert.ok(catalog.some(topic => topic.id === "channel-slack"), "Slack, including its intro message, is listed");
    await chat("articles");
    t.assert.deepEqual(value("articles").topics.map(topic => topic.id), calls.articles.topics);
    for (const topic of value("articles").topics) {
      t.assert.deepEqual(Object.keys(topic).sort(), ["body", "id"]);
      t.assert.ok(topic.body.includes("## Common misconceptions"));
    }
    for (const tag of ["invalid", "mixed", "missingTopics", "listWithTopics"]) {
      await chat(tag);
      t.assert.match(outputs.get(tag)?.type ?? "", /error/);
    }
    await connection(t, team.id, markers[0], owner);
    await connection(t, team.id, markers[1]);
    await connection(t, team.id, markers[4], peer);
    await connection(t, other.id, markers[5]);
    for (const [organization, name] of [[team, markers[2]], [other, markers[6]]]) {
      await t.query('INSERT INTO mcp_server (id,"organizationId",name,url,"updatedAt") VALUES ($1,$2,$3,$4,now())',
        [randomUUID(), organization.id, name, t.stack.mcp.url]);
    }
    const form = new FormData();
    form.append("file", new File(["---\nname: orga-audit\ndescription: Check the team's monthly inventory.\n---\nReview inventory.\n"], "orga-audit/SKILL.md"));
    const uploaded = await fetch(t.base + "/api/orgs/" + team.id + "/skills/import", {
      method: "POST", headers: { origin: t.base, cookie: owner.cookie }, body: form,
    });
    t.assert.equal(uploaded.status, 200, await uploaded.text());
    await chat("personal");
    await room("DOWNER", "dm");
    await room("CINTERNAL", "team");
    await room("CEXTERNAL", "external");
    await room("CUNKNOWN", "unknown");
    await room("CGUEST", "guestListener");
    for (const [tag, expected] of [["personal", markers.slice(0, 4)], ["dm", markers.slice(0, 4)],
      ["team", markers.slice(1, 4)], ["external", []], ["unknown", []], ["guestListener", []]]) {
      const caps = value(tag).liveCapabilities;
      for (const name of markers) t.assert.equal(JSON.stringify(caps).includes(name), expected.includes(name), tag + ": " + name);
      // A team channel says that the asker's own account can be used, without its name.
      if (tag === "team") {
        t.assert.equal(caps.personalConnectorsVisibility, "visible");
        t.assert.deepEqual(caps.connectors.accounts.filter(account => account.scope === "personal").map(account => account.name), [undefined]);
      }
      if (tag === "unknown" || tag === "guestListener") t.assert.equal(caps.connectors.reason, "audience_unverified");
    }
    // The disposable database remains available; only the account relation is unavailable.
    await t.query('ALTER TABLE connection RENAME TO manual_unavailable_connection');
    try {
      await chat("outage");
      t.assert.equal(value("outage").liveCapabilities.connectors.status, "unavailable");
    } finally {
      await t.query('ALTER TABLE manual_unavailable_connection RENAME TO connection');
    }
    const log = await readFile(join(t.stack.logDir, "web-manual-eve.log"), "utf8");
    t.assert.ok(log.includes("waka.manual.lookup"));
    t.assert.ok(log.includes("INVALID_TOOL_INPUT"));
    t.assert.ok(!log.includes(invalid));
  } finally {
    await web?.stop();
    await slack.close();
  }
}, { timeout: 900000 });
