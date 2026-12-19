// Signed Bot Connector requests to a real local Eve service. Microsoft and model endpoints stay on loopback.
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { test, waitFor } from "../harness.mjs";

const model = "anthropic/claude-sonnet-5.5";
const serviceUrl = "https://smba.trafficmanager.net/emea/";
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

test("Teams: signed private chat, room mentions, duplicate delivery and changed membership", async t => {
  const admin = await t.user("Pilot admin");
  const team = await t.team(admin, "Pilot");
  const tenant = randomUUID(), appId = randomUUID();
  const from = { id: "sender", aadObjectId: randomUUID(), name: "Pilot admin" };
  const bot = { id: "28:" + appId, name: "Waka" };
  const member = { ...from, email: admin.email, userPrincipalName: admin.email, tenantId: tenant, userRole: "user" };
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwt = audience => {
    const now = Math.floor(Date.now() / 1000);
    const input = encode({ typ: "JWT", alg: "RS256", kid: "fixture" }) + "." +
      encode({ iss: "https://api.botframework.com", aud: audience, serviceurl: serviceUrl, iat: now, exp: now + 300 });
    return input + "." + sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
  };
  await t.query('INSERT INTO teams_connection (id,"organizationId","teamsTenantId","createdById") VALUES ($1,$2,$3,$4)',
    [randomUUID(), team.id, tenant, admin.userId]);
  const posts = [], prompts = [], requests = [];
  let guest = false;
  const fake = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const json = (value, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    const path = req.url;
    if (path === "/v1/.well-known/openidconfiguration") return json({ jwks_uri: "https://login.botframework.com/keys" });
    if (path === "/keys") return json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "fixture" }] });
    if (path === "/botframework.com/oauth2/v2.0/token") return json({ access_token: "local-token", expires_in: 3600 });
    if (path === "/v1/models/catalog") return json({
      models: [{ slug: model, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200000 }] }],
      providerAliases: {},
    });
    if (path.endsWith("/language-model")) {
      const { prompt } = JSON.parse(body);
      const input = JSON.stringify(prompt.filter(m => m.role === "user").at(-1));
      prompts.push(input);
      const schedule = input.includes("#e2e schedule") && !JSON.stringify(prompt).includes("weekly-check");
      if (schedule) {
        const frames = [
          { type: "tool-call", toolCallId: "weekly-check", toolName: "schedule_task",
            input: JSON.stringify({ kind: "weekly", weekdays: [1], time: "09:00", title: "Stock check", instruction: "Summarize inventory." }) },
          { type: "finish", finishReason: { unified: "tool-calls" }, providerMetadata: { gateway: { cost: "0.000080" } },
            usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } },
        ];
        return res.writeHead(200, { "content-type": "text/event-stream" }).end(frames.map(part => "data: " + JSON.stringify(part) + "\n\n").join(""));
      }
      const revoke = input.includes("membership change");
      if (revoke) guest = true;
      const delta = revoke ? "Do not deliver" : input.includes("private test") ? "Private reply" :
        input.includes("[Scheduled task") ? "Inventory ready" : JSON.stringify(prompt).includes("weekly-check") ? "Reminder saved" : "Room reply";
      const parts = [{ type: "text-start", id: "reply" }, { type: "text-delta", id: "reply", delta }, { type: "text-end", id: "reply" },
        { type: "finish", finishReason: { unified: "stop" }, providerMetadata: { gateway: { cost: "0.000080" } },
          usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } }];
      return res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map(part => "data: " + JSON.stringify(part) + "\n\n").join(""));
    }
    if (req.headers.authorization !== "Bearer local-token") return json({}, 401);
    if (path.endsWith("/members/sender")) return json(member);
    if (path.endsWith("/members")) {
      requests.push({ path, guest });
      return json(guest ? [member, { ...member, id: "guest", userRole: "guest" }] : [member]);
    }
    if (path === "/emea/v3/conversations") return json({ id: "direct" });
    if (path.includes("/activities")) {
      const activity = JSON.parse(body);
      const id = randomUUID();
      if (activity.type === "message") posts.push({ path, ...activity, id });
      return json({ id });
    }
    return json({}, 404);
  }).listen(0, "127.0.0.1");
  await once(fake, "listening");
  const origin = "http://127.0.0.1:" + fake.address().port;
  let web;
  try {
    const { PORT, WAKA_NEXT_DIST_DIR, ...local } = t.stack.env;
    web = await t.stack.startWeb("teams-messages", {
      ...local, BETTER_AUTH_URL: "https://localhost", TEAMS_APP_ID: appId, TEAMS_APP_PASSWORD: randomUUID(),
      WAKA_FLAG_TEAMS_CHANNEL: team.id, WAKA_E2E_TEAMS_ORIGIN: origin, WAKA_E2E_GATEWAY_ORIGIN: origin,
      WAKA_MODEL: model, AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_E2E_BASE_SANDBOX: "1", AISA_API_KEY: "",
    }, { cleanEnv: true });
    const route = web.url + "/eve/v1/teams";
    const send = async (text, fields = {}, audience = appId) => {
      const response = await fetch(route, { method: "POST", headers: {
        authorization: "Bearer " + jwt(audience), "content-type": "application/json",
      }, body: JSON.stringify({ id: randomUUID(), type: "message", channelId: "msteams", serviceUrl, from, recipient: bot,
        conversation: { id: "direct", conversationType: "personal", tenantId: tenant },
        channelData: { tenant: { id: tenant } }, text, ...fields }) });
      await response.text();
      return response.status;
    };
    const posted = text => waitFor(() => posts.find(item => item.text === text), { timeout: 50_000, message: text });
    t.assert.equal(await send("ignored", {}, randomUUID()), 401);
    t.assert.equal(await send("ignored", { serviceUrl: "https://smba.trafficmanager.net/amer/" }), 401);
    t.assert.equal(await send("ignored", { conversation: { id: "other", tenantId: randomUUID(), conversationType: "personal" } }), 200);
    t.assert.equal(await send("help"), 200);
    await waitFor(() => posts.some(item => item.text.includes("Approval and sign-in cards")), { message: "fixed help", timeout: 30_000 });
    t.assert.equal(prompts.length, 0);
    t.assert.equal(await send("private test", { id: "private" }), 200);
    t.assert.equal((await posted("Private reply")).path, "/emea/v3/conversations/direct/activities");
    await send("private test", { id: "private" });
    const room = { id: "room", tenantId: tenant, conversationType: "channel", isGroup: true };
    await send("unmentioned", { conversation: room });
    const entities = [{ type: "mention", mentioned: bot, text: "<at>Waka</at>" }];
    await send("<at>Waka</at> room test", { id: "root", conversation: room, entities });
    t.assert.equal((await posted("Room reply")).path, "/emea/v3/conversations/room/activities/root");
    t.assert.equal(prompts.length, 2);
    await send("<at>Waka</at> #e2e schedule", { id: "schedule", conversation: room, entities });
    const card = await waitFor(() => posts.find(p => p.attachments?.[0]?.content?.actions), { message: "private approval", timeout: 40_000 });
    t.assert.equal(card.path, "/emea/v3/conversations/direct/activities");
    t.assert.ok(!posts.some(p => p.path.includes("/room/") && p.attachments?.length));
    const choice = card.attachments[0].content.actions.find(action => action.data?.choice === "approve");
    t.assert.ok(choice);
    const tasks = () => t.query('SELECT id, visibility FROM reminder WHERE "organizationId" = $1', [team.id]);
    t.assert.equal((await tasks()).length, 0);
    await send("", { value: choice.data, replyToId: card.id });
    t.assert.equal((await posted("Reminder saved")).path, "/emea/v3/conversations/room/activities/schedule");
    const [task] = await tasks();
    t.assert.equal(task.visibility, "org");
    // A manual occurrence exercises the same recorded thread without waiting for next Monday.
    await t.query(`INSERT INTO reminder_occurrence (id, "reminderId", "scheduledAt", status, trigger)
      VALUES ($1, $2, now(), 'pending', 'manual')`, [randomUUID(), task.id]);
    const tick = await fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" });
    t.assert.equal(tick.status, 200);
    t.assert.equal((await posted("Inventory ready")).path, "/emea/v3/conversations/room/activities/schedule");
    const beforeChange = prompts.length;
    await send("<at>Waka</at> membership change", { id: "child", replyToId: "root", conversation: room, entities });
    await waitFor(() => requests.some(r => r.guest), { message: "live audience recheck", timeout: 40_000 });
    t.assert.equal(prompts.length, beforeChange + 1);
    t.assert.equal(posts.filter(p => p.text === "Private reply").length, 1);
    t.assert.ok(!posts.some(p => p.text === "Do not deliver"));
  } finally {
    await web?.stop();
    fake.closeAllConnections();
    await new Promise(resolve => fake.close(resolve));
  }
}, { timeout: 240_000 });
