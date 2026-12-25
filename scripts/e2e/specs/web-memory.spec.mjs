// Check the first provider request and the channel receipt, using real Eve channels and local platform transports.
import { createHmac, randomUUID } from "node:crypto";
import { startFakeSlack } from "../fake-slack.mjs";
import { test, waitFor } from "../harness.mjs";

const model = "anthropic/claude-sonnet-5.5";
const telegram = "123456:local-memory-test";
const sender = 59385187;
const wa = "5511912345678";
const phone = "100000000000001";
const personal = "Weekly reports use the saffron heading.";
const revised = "Weekly reports use the blue heading.";
const teamFact = "Our shared release name is Tern.";
const otherTeamFact = "The second organization uses the name Larch.";
const privateFact = "The private room uses project Elm.";
const groupFact = "The group DM uses project Juniper.";
const channelFact = "The public room uses project Hazel.";
const topicFact = "The website code is in the storefront repository.";

test("memory follows a bound member across four chat channels and only reaches the right audiences", async t => {
  const owner = await t.user("Memory owner");
  const team = await t.team(owner, "Memory channels");
  const peer = await t.member(owner, team, "Memory peer");
  const slackOnlyEmail = t.uid("e2e-slack-") + "@example.test";
  const dmPeers = { DOWNER: "UOWNER", DPEER: "UPEER", DUNBOUND: "UUNBOUND", DGUEST: "USINGLE", DFRESH: "UOWNER", DAFTER: "UOWNER" };
  const first = new Map();
  const complete = new Set();
  const receipts = [];
  const acknowledged = new Set();
  let roomLookups = 0;
  let senderLookups = 0;
  let lookupsBeforeRoomSave;
  let roomSaveLookups;
  let sendersBeforeRoomSave;
  let roomSaveSenderLookups;
  let teamTopics = false;
  // Each case makes one tool call; a third element replaces the `"success":true` its result must contain.
  const calls = new Map([
    ["personal", ["personal__save_memory", { text: personal }]],
    ["team", ["organization__save_memory", { text: teamFact }]],
    ["topic", ["organization__save_memory", { text: topicFact, topic: "GitHub" }]],
    ["lookup", ["organization__search_memory", { query: "github storefront" }, topicFact]],
    ["otherTeam", ["organization__save_memory", { text: otherTeamFact }]],
    ["room", ["channel__save_memory", { text: channelFact }]],
    ["private", ["channel__save_memory", { text: privateFact }]],
    ["group", ["channel__save_memory", { text: groupFact }]],
    ["revise", ["personal__save_memory", { text: revised }]],
    ["removeOld", ["personal__remove_memory", { index: 0 }]],
    ["forget", ["personal__remove_memory", { index: 1 }]],
  ]);
  const token = "xoxb-e2e-slack";
  const teamId = "TMEMORY";
  const api = await startFakeSlack({ teamId, botToken: token, async handleRequest(req, res) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const input = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    const json = value => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.url === "/v1/models/catalog") return json({ models: [{ slug: model, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200000 }] }], providerAliases: {} });
    if (req.url.endsWith("/language-model")) {
      const tag = input.prompt.flatMap(m => m.role === "user" ? [...JSON.stringify(m.content).matchAll(/memory-case-(\w+)/g)].map(a => a[1]) : []).at(-1);
      if (tag && !first.has(tag)) {
        first.set(tag, input);
        if (tag === "room") {
          lookupsBeforeRoomSave = roomLookups;
          sendersBeforeRoomSave = senderLookups;
        }
      }
      const write = calls.get(tag);
      if (write && input.prompt.some(m => m.role === "tool" && m.content.some(part =>
        part.toolCallId === "save-" + tag && part.toolName === write[0] && part.type === "tool-result" && JSON.stringify(part.output).includes(write[2] ?? '"success":true')))) {
        if (tag === "room") {
          roomSaveLookups = roomLookups - lookupsBeforeRoomSave;
          roomSaveSenderLookups = senderLookups - sendersBeforeRoomSave;
        }
        acknowledged.add(tag);
      }
      const saving = write && !complete.has(tag);
      if (saving) complete.add(tag);
      const parts = saving ? [{ type: "tool-call", toolName: write[0], toolCallId: "save-" + tag, input: JSON.stringify(write[1]) }]
        : [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: "Received " + (tag ?? "welcome") }, { type: "text-end", id: "r" }];
      parts.push({ type: "finish", finishReason: { unified: saving ? "tool-calls" : "stop" },
        usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } }, providerMetadata: { gateway: { cost: "0.00008" } } });
      return res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map(p => "data: " + JSON.stringify(p) + "\n\n").join(""));
    }
    receipts.push(JSON.stringify(input));
    if (req.url.startsWith("/bot")) {
      const result = req.url.endsWith("/getMe") ? { id: 123456, is_bot: true, first_name: "Waka", username: "WakaTestBot" } :
        { message_id: receipts.length, date: 1780000000, chat: { id: sender, type: "private" }, text: input.text };
      return json({ ok: true, result });
    }
    if (req.url.endsWith("/messages")) return json({ messaging_product: "whatsapp", contacts: [{ input: wa, wa_id: wa }], messages: [{ id: "wamid.test." + receipts.length }] });
    if (req.url.endsWith("/users.info") && input.user === "UUNBOUND") senderLookups++;
    if (req.url.endsWith("/users.info")) return json({ ok: true, user: { id: input.user, team_id: teamId,
      is_restricted: input.user === "UGUEST", is_ultra_restricted: input.user === "USINGLE", profile: { email: input.user === "UOWNER" ? owner.email : input.user === "UPEER" ? peer.email : input.user === "UUNBOUND" ? slackOnlyEmail : "guest@example.test" } } });
    if (req.url.endsWith("/conversations.members")) return json({ ok: true,
      members: ["UBOT", "UOWNER", "UPEER", "UUNBOUND", ...(input.channel === "CMIXED" ? ["UGUEST"] : [])] });
    if (req.url.endsWith("/users.list")) return json({ ok: true, members: ["UOWNER", "UPEER", "UUNBOUND", "UGUEST"]
      .map(id => ({ id, team_id: teamId, is_restricted: id === "UGUEST" })) });
    if (req.url.endsWith("/conversations.list")) return json({ ok: true, channels: [] });
    if (req.url.endsWith("/conversations.info")) {
      const id = input.channel;
      if (id === "CPUBLIC") roomLookups++;
      if (id === "CERROR") return json({ ok: false, error: "missing_scope" });
      return json({ ok: true, channel: { id, is_im: id.startsWith("D"), user: dmPeers[id], is_channel: id.startsWith("C"), is_mpim: id.startsWith("G"),
        is_shared: id === "CEXTERNAL", is_private: id === "CPRIVATE" } });
    }
    if (/conversations\.(history|replies)$/.test(req.url)) return json({ ok: true, messages: [], has_more: false });
    return json({ ok: true, channel: input.channel, ts: input.ts || "1796000001.000000", permalink: "https://slack.example.test/thread" });
  } });
  const origin = api.env.WAKA_E2E_SLACK_ORIGIN;
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...base } = t.stack.env;
  let web;
  try {
    web = await t.stack.startWeb("web-schedule", { ...base, ...api.env, SLACK_API_URL: origin + "/api/",
      WAKA_E2E_BASE_SANDBOX: "1",
      TELEGRAM_BOT_TOKEN: telegram, WAKA_E2E_TELEGRAM_ORIGIN: origin, WAKA_E2E_GATEWAY_ORIGIN: origin,
      WHATSAPP_API_URL: origin, WHATSAPP_APP_SECRET: "local-secret", WHATSAPP_ACCESS_TOKEN: "local-access",
      WHATSAPP_PHONE_NUMBER_ID: phone, WHATSAPP_DISPLAY_NUMBER: "15550000000", WHATSAPP_VERIFY_TOKEN: "local-verify",
      WAKA_MODEL: model, AI_GATEWAY_API_KEY: "test-gateway-key" }, { cleanEnv: true });
    const page = await t.page(owner);
    await page.goto(web.url + "/channels");
    // The first visit compiles this page and its routes, which can take half a minute on a slow machine.
    await page.getByRole("link", { name: "Add to Slack", exact: true }).click({ timeout: 60_000 });
    await page.getByRole("link", { name: "Allow", exact: true }).click();
    await page.getByRole("button", { name: "Skip for now" }).click();
    await page.getByText("Connected to E2E Slack", { exact: true }).waitFor();
    await page.waitForURL(web.url + "/channels");
    const [{ id }] = await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, owner.userId]);
    await t.query('INSERT INTO telegram_binding ("memberId","telegramUserId","boundAt") VALUES ($1,$2,now())', [id, String(sender)]);
    await t.query('INSERT INTO whatsapp_binding ("memberId","waUserId","boundAt","teamNumber") VALUES ($1,$2,now(),$3)', [id, wa, "15550000000"]);
    await page.goto(web.url + "/chat");
    await page.locator(".is-assistant").filter({ hasText: "Received welcome" }).waitFor({ timeout: 90000 });
    async function chat(tag, memberPage = page) {
      const input = memberPage.getByRole("textbox", { name: "Message Waka" });
      await memberPage.getByRole("button", { name: "Send", exact: true }).waitFor();
      await input.fill("memory-case-" + tag);
      await input.press("Enter");
      await memberPage.locator(".is-assistant").filter({ hasText: "Received " + tag }).waitFor({ timeout: 90000 });
    }
    async function post(platform, body, headers, tag, replyText = "Received " + tag) {
      const start = receipts.length;
      const resp = await fetch(web.url + "/eve/v1/" + platform, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
      t.assert.equal(resp.status, 200, await resp.text());
      await waitFor(() => receipts.slice(start).some(text => text.includes(replyText)), { timeout: 90000, message: platform + " receipt for " + tag });
    }
    let seq = 0;
    async function slack(room, user, tag, replyText) {
      const ts = "1796000000." + String(++seq).padStart(6, "0");
      const dm = room.startsWith("D");
      const event = { type: dm ? "message" : "app_mention", user, text: (dm ? "" : "<@UBOT> ") + "memory-case-" + tag, channel: room, channel_type: dm ? "im" : "channel", ts };
      const body = JSON.stringify({ type: "event_callback", team_id: teamId, api_app_id: "AE2E", event_id: randomUUID(), authorizations: [{ team_id: teamId, user_id: "UBOT", is_bot: true }], event });
      const timestamp = String(Math.floor(Date.now() / 1000));
      await post("slack", body, { "x-slack-request-timestamp": timestamp, "x-slack-signature": "v0=" + createHmac("sha256", api.env.SLACK_SIGNING_SECRET).update("v0:" + timestamp + ":" + body).digest("hex") }, tag, replyText);
    }
    // A slot suffixed with ":read" is recalled without save and remove tools.
    function check(tag, slots, notes, topics = teamTopics) {
      const input = first.get(tag);
      t.assert.ok(input, tag);
      const directory = input.tools.some(tool => tool.name === "list_team_members");
      t.assert.equal(directory, !["external", "guestListener", "error"].includes(tag), tag + " directory access");
      const actual = input.tools.map(t => t.name).filter(n => n?.endsWith("_memory")).sort();
      const team = slots.some(s => s.startsWith("organization"));
      const expected = slots.flatMap(s => s.endsWith(":read") ? [] : [s + "__remove_memory", s + "__save_memory"]);
      if (team) expected.push("organization__read_memory", "organization__search_memory");
      t.assert.deepEqual(actual, expected.sort(), tag);
      const recall = input.prompt.filter(m => JSON.stringify(m.content).includes("# Persistent memories for "));
      t.assert.ok(recall.every(m => m.role === "user"), tag);
      for (const note of [personal, revised, teamFact, otherTeamFact, channelFact, privateFact, groupFact]) t.assert.equal(JSON.stringify(recall).includes(note), notes.includes(note), tag + ": " + note);
      const index = input.prompt.filter(m => JSON.stringify(m.content).includes("# Memory topics for organization"));
      t.assert.deepEqual(index.map(m => [m.role, JSON.stringify(m.content).includes("- github (1 entry)")]), team && topics ? [["user", true]] : [], tag + ": topic index");
      t.assert.equal(JSON.stringify(input.prompt.filter(m => m.role === "user")).includes(topicFact), false, tag + ": topic entries stay out of recall");
    }
    const direct = ["organization", "personal"];
    await chat("personal");
    check("personal", direct, []);
    await chat("team");
    check("team", direct, [personal]);
    await chat("topic");
    check("topic", direct, [personal, teamFact]);
    teamTopics = true;
    // Create a second organization while the same agent process is already serving the first.
    const otherOwner = await t.user("Second memory owner");
    await t.team(otherOwner, "New memory organization");
    const otherPage = await t.page(otherOwner);
    await otherPage.goto(web.url + "/chat");
    await otherPage.locator(".is-assistant").filter({ hasText: "Received welcome" }).waitFor({ timeout: 90000 });
    await chat("otherTeam", otherPage);
    check("otherTeam", direct, [], false);
    await chat("otherRecall", otherPage);
    check("otherRecall", direct, [otherTeamFact], false);
    await slack("DOWNER", "UOWNER", "dm");
    check("dm", direct, [personal, teamFact]);
    const tgBody = JSON.stringify({ update_id: 11, message: { message_id: 11, date: 1780000000, chat: { id: sender, type: "private" }, from: { id: sender, is_bot: false, first_name: "A" }, text: "memory-case-telegram" } });
    const tgSecret = createHmac("sha256", base.BETTER_AUTH_SECRET).update("waka:telegram-webhook:" + telegram).digest("hex");
    await post("telegram", tgBody, { "x-telegram-bot-api-secret-token": tgSecret }, "telegram");
    check("telegram", direct, [personal, teamFact]);
    const waBody = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "local", changes: [{ field: "messages", value: {
      messaging_product: "whatsapp", metadata: { phone_number_id: phone, display_phone_number: "15550000000" }, contacts: [{ profile: { name: "A" }, wa_id: wa }],
      messages: [{ from: wa, id: "wamid." + randomUUID(), timestamp: String(Math.floor(Date.now()/1000)), type: "text", text: { body: "memory-case-whatsapp" } }],
    } }] }] });
    await post("whatsapp", waBody, { "x-hub-signature-256": "sha256=" + createHmac("sha256", "local-secret").update(waBody).digest("hex") }, "whatsapp");
    check("whatsapp", direct, [personal, teamFact]);
    for (const [room, actor, tag, tools, notes] of [
      ["DPEER", "UPEER", "peer", direct, [teamFact]],
      ["CPUBLIC", "UUNBOUND", "room", ["channel", "organization"], [teamFact]],
      ["CPUBLIC", "UPEER", "public", ["channel", "organization"], [teamFact, channelFact]],
      ["CPRIVATE", "UPEER", "private", ["channel", "organization:read"], [teamFact]],
      ["GMPIM", "UPEER", "group", ["channel", "organization:read"], [teamFact]],
      ["CPRIVATE", "UOWNER", "privateAgain", ["channel", "organization:read"], [teamFact, privateFact]],
      ["GMPIM", "UOWNER", "groupAgain", ["channel", "organization:read"], [teamFact, groupFact]],
      ["CPRIVATE", "UPEER", "lookup", ["channel", "organization:read"], [teamFact, privateFact]],
      ["CEXTERNAL", "UPEER", "external", ["channel"], []],
      ["CMIXED", "UPEER", "guestListener", ["channel"], []],
      ["CERROR", "UPEER", "error", ["channel"], []],
      ["DUNBOUND", "UUNBOUND", "unbound", ["organization"], [teamFact]],
    ]) {
      await slack(room, actor, tag);
      check(tag, tools, notes);
    }
    for (const [room, user, tag] of [["CPUBLIC", "UGUEST", "guest"], ["DGUEST", "USINGLE", "singleGuest"]]) {
      await slack(room, user, tag, "Slack guests can use Waka once a team admin invites them with the email address they use in Slack. Your admins: " + owner.name);
      t.assert.equal(first.has(tag), false, "unmatched guests never reach the model or its memory");
    }
    const invitation = await t.api(owner, "/api/auth/organization/invite-member", {
      method: "POST", body: { email: slackOnlyEmail, role: "member", organizationId: team.id },
    });
    const joined = await t.signIn(slackOnlyEmail);
    await t.api(joined, "/api/auth/organization/accept-invitation", { method: "POST", body: { invitationId: invitation.id } });
    await slack("DUNBOUND", "UUNBOUND", "registered");
    check("registered", direct, [teamFact]);
    await slack("CPUBLIC", "UUNBOUND", "registeredRoom");
    check("registeredRoom", ["channel", "organization"], [teamFact, channelFact]);
    await slack("DOWNER", "UOWNER", "revise");
    await slack("DOWNER", "UOWNER", "removeOld");
    await slack("DFRESH", "UOWNER", "corrected");
    check("corrected", direct, [teamFact, revised]);
    await chat("forget");
    await slack("DAFTER", "UOWNER", "forgotten");
    check("forgotten", direct, [teamFact]);
    // This interval includes the tool execution and Eve resolving tools for the next model step.
    for (const count of [roomSaveLookups, roomSaveSenderLookups]) {
      t.assert.ok(count >= 1 && count <= 2, `Slack lookups between the model call and save receipt: ${count}`);
    }
    t.assert.deepEqual([...acknowledged].sort(), [...calls.keys()].sort());
  } finally {
    await web?.stop();
    await api.close();
  }
}, { timeout: 900000 });
