// Signed Bot Connector requests to a real local Eve service. Microsoft and model endpoints stay on loopback.
import { execFileSync } from "node:child_process";
import { createHmac, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, waitFor } from "../harness.mjs";
import { CONTINUES, continuesAfterTopUp } from "../top-up.mjs";

const model = "anthropic/claude-sonnet-5.6";
const serviceUrl = "https://smba.trafficmanager.net/emea/";
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

// Only the local fake Entra endpoint receives the client assertion.
async function fileCredentials(prefix) {
  const dir = await mkdtemp(join(tmpdir(), "teams-file-cert-"));
  try {
    const key = join(dir, "key.pem"), cert = join(dir, "cert.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
      "-subj", "/CN=Teams File E2E", "-keyout", key, "-out", cert], { stdio: "ignore" });
    return { [prefix + "_CERTIFICATE"]: await readFile(cert, "utf8"), [prefix + "_PRIVATE_KEY"]: await readFile(key, "utf8") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A shell command that writes a 2880 × 1800 PNG, larger than Teams shows in a chat. */
const drawPicture = path => `python3 -c "
import struct, zlib
chunk = lambda kind, data: struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
rows = (b'\\0' + b'\\x30\\x90\\xf0' * 2880) * 1800
open('${path}', 'wb').write(b'\\x89PNG\\r\\n\\x1a\\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 2880, 1800, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b''))
"`;

test("Teams: signed private chat and attachments, room mentions and follow-ups, duplicate delivery and changed membership", async t => {
  const admin = await t.user("Pilot admin");
  const team = await t.team(admin, "Pilot");
  const colleague = await t.member(admin, team, "Pilot colleague");
  const hostTeam = randomUUID(), tenant = randomUUID(), appId = randomUUID(), graphAppId = randomUUID();
  const from = { id: "sender", aadObjectId: randomUUID(), name: "Pilot admin" };
  const bot = { id: "28:" + appId, name: "Waka" };
  const member = { ...from, email: admin.email, userPrincipalName: admin.email, tenantId: tenant, userRole: "user" };
  const bystander = { id: "colleague", aadObjectId: randomUUID(), name: "Pilot colleague" };
  const teammate = { ...bystander, email: colleague.email, userPrincipalName: colleague.email, tenantId: tenant, userRole: "user" };
  const newcomer = { id: "newcomer", aadObjectId: randomUUID(), name: "New employee", tenantId: tenant, userRole: "user" };
  const visitor = { id: "guest", aadObjectId: randomUUID(), name: "Pilot guest", tenantId: tenant, userRole: "guest" };
  const reviewQuestion = "What should our partners count?";
  const draftAnswer = "Please count the red boxes, then report the total.";
  const contextLine = "The inventory count is 37.";
  const chatter = "Alex, lunch is on the table.";
  const question = "Waka, which shelf should I check?";
  const groupQuestion = "Waka, when is the group count?";
  const groupNote = "Shelf D moved to the north room.";
  const recap = "Tidy up the above";
  const recapAnswer = "Shelf D is in the north room. Should I add the date?";
  const shelfCount = "Shelf F holds 12 boxes.";
  const lateMention = "Late mention ", lateAnswer = "Shelf E is free.";
  const lockUpAt = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10) + " 18:00";
  const typedRequest = "Remind this group to lock up", typedYes = "Sounds good to me", typedSaved = "Lock-up reminder saved";
  const goalRequest = "Keep counting until every shelf is done", goalResult = "All 37 shelves are counted.";
  const goalQuestion = "Does the back room count too?", goalAnswer = "Yes, count both rooms";
  const eventRequest = "Tell me here about each new order", eventSaved = "Order automation saved", eventResult = "Order 7 is paid.";
  const heldTurns = [
    { question: "Prepare the first count.", answer: "Obsolete count completed." },
    { question: "Prepare the replacement count.", answer: "Replacement count completed." },
  ].map(turn => ({ ...turn, ...Promise.withResolvers() }));
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const imagePath = "/emea/v3/attachments/pasted/views/original";
  const image = { contentType: "image/*", name: "pasted.png", contentUrl: new URL(imagePath, serviceUrl).href };
  const sharepoint = "https://pilot-my.sharepoint.com";
  const signatureMarker = "e2e-signature-" + randomUUID();
  const downloadPath = "/personal/pilot/_layouts/15/download.aspx?tempauth=" + signatureMarker;
  const document = { contentType: "application/vnd.microsoft.teams.file.download.info", name: "stock.txt",
    content: { downloadUrl: sharepoint + downloadPath, tenantId: tenant, fileType: "txt", uniqueId: randomUUID() } };
  const expiredPath = "/personal/pilot/expired?tempauth=" + signatureMarker;
  const documentText = "Shelf C has forty blue crates.";
  const graphDocumentText = "The Graph stock sheet counts 52 amber crates.";
  const graphShare = sharepoint + "/:t:/s/pilot/" + randomUUID();
  const deniedShare = sharepoint + "/:t:/s/pilot/" + randomUUID();
  const graphDownloadPath = "/download/graph?tempauth=" + signatureMarker;
  const sharePath = url => "/v1.0/shares/u!" + Buffer.from(url).toString("base64url") + "/driveItem";
  const graphRequests = [];
  const fileRequests = [];
  const uploadGate = Promise.withResolvers();
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwt = audience => {
    const now = Math.floor(Date.now() / 1000);
    const input = encode({ typ: "JWT", alg: "RS256", kid: "fixture" }) + "." +
      encode({ iss: "https://api.botframework.com", aud: audience, serviceurl: serviceUrl, iat: now, exp: now + 300 });
    return input + "." + sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
  };
  await t.query('INSERT INTO teams_connection (id,"organizationId","teamsTenantId","createdById","graphFilesAppId","createdAt") VALUES ($1,$2,$3,$4,$5,$6)',
    [randomUUID(), team.id, tenant, admin.userId, graphAppId, new Date(Date.now() - 3_600_000).toISOString()]);
  // Waka ignores a click until it has saved the ID that Teams returned for the card. A click here waits for that change.
  const unsaved = new Map();
  const cardOf = data => data?.wakaCard ?? data?.wakaDraft;
  const cardRecord = async card => (await t.query("SELECT value FROM chat_state_cache WHERE right(cache_key, 64) = $1", [card]))[0]?.value;
  const posts = [], reactions = [], prompts = [], requests = [];
  let guest = false;
  let quietToolCalled = false;
  const fake = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const json = (value, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    const path = req.url;
    if (path === "/v1/.well-known/openidconfiguration") return json({ jwks_uri: "https://login.botframework.com/keys" });
    if (path === "/keys") return json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "fixture" }] });
    if (path === "/botframework.com/oauth2/v2.0/token") return json({ access_token: "local-token", expires_in: 3600 });
    if (path === `/${tenant}/oauth2/v2.0/token`) {
      const form = new URLSearchParams(body);
      const graph = form.get("scope") === "https://graph.microsoft.com/.default";
      if (graph && form.get("client_id") === appId && form.get("client_secret")) {
        return json({ token_type: "Bearer", access_token: "local-roster-token", expires_in: 3600 });
      }
      if (graph) graphRequests.push("token");
      else fileRequests.push("file-token");
      if (req.method !== "POST" || req.headers["x-e2e-host"] !== "login.microsoftonline.com" ||
          form.get("grant_type") !== "client_credentials" || form.get("client_id") !== (graph ? graphAppId : appId) ||
          (!graph && form.get("scope") !== sharepoint + "/.default") || !form.get("client_assertion") ||
          form.get("client_assertion_type") !== "urn:ietf:params:oauth:client-assertion-type:jwt-bearer") return json({}, 400);
      return json({ token_type: "Bearer", access_token: graph ? "local-graph-token" : "local-sharepoint-token", expires_in: 3600 });
    }
    if (req.headers["x-e2e-host"] === "graph.microsoft.com") {
      if (req.method === "GET" && req.headers.authorization === "Bearer local-roster-token" &&
          path.startsWith(`/v1.0/teams/${hostTeam}/channels/`) && path.endsWith("/allMembers")) {
        const people = guest ? [member, teammate, visitor] : [member, teammate];
        return json({ value: people.map(person => ({
          "@odata.type": "#microsoft.graph.aadUserConversationMember", id: person.id,
          tenantId: tenant, userId: person.aadObjectId, roles: person === visitor ? ["guest"] : [],
        })) });
      }
      if (req.method === "GET" && req.headers.authorization === "Bearer local-roster-token" &&
          path === `/v1.0/teams/${hostTeam}/channels/room/messages/request-file`) {
        return json({ id: "request-file", messageType: "message", lastEditedDateTime: null, deletedDateTime: null,
          from: { user: { id: member.aadObjectId } }, channelIdentity: { teamId: hostTeam, channelId: "room" },
          attachments: [{ id: "file", name: "stock.txt", contentType: "reference", contentUrl: deniedShare }] });
      }
      if (req.method !== "GET" || req.headers.authorization !== "Bearer local-graph-token") return json({}, 401);
      const { pathname } = new URL(path, "https://graph.microsoft.com");
      graphRequests.push(pathname);
      for (const [url, id] of [[graphShare, "item1"], [deniedShare, "item2"]]) {
        if (pathname === sharePath(url)) return json({
          id, name: "stock.txt", webUrl: url, file: { mimeType: "text/plain" }, parentReference: { driveId: "drive1" },
        });
        if (pathname === sharePath(url).replace("/driveItem", "/permission")) return json(
          { roles: ["read"], link: { scope: id === "item1" ? "organization" : "anonymous", type: "view", webUrl: url } },
        );
      }
      if (pathname === "/v1.0/drives/drive1/items/item1/content") {
        return res.writeHead(302, { location: sharepoint + graphDownloadPath }).end();
      }
      return json({}, 404);
    }
    if (path === graphDownloadPath) {
      graphRequests.push("download");
      if (req.method !== "GET" || req.headers["x-e2e-host"] !== "pilot-my.sharepoint.com" ||
          req.headers.authorization) return json({}, 403);
      return res.writeHead(200, { "content-type": "text/plain" }).end(graphDocumentText);
    }
    if (path === "/upload?sig=" + signatureMarker) {
      if (req.method !== "PUT" || req.headers.authorization !== "Bearer local-sharepoint-token") return json({}, 403);
      await uploadGate.promise;
      fileRequests.push("uploaded:" + body);
      return json({ id: "stock" }, 201);
    }
    if (path === expiredPath) {
      fileRequests.push("expired");
      return json({ message: signatureMarker }, 403);
    }
    if (path === downloadPath) {
      fileRequests.push("document");
      if (req.method !== "GET" || req.headers["x-e2e-host"] !== "pilot-my.sharepoint.com" ||
          req.headers.authorization !== "Bearer local-sharepoint-token") return json({}, 401);
      return res.writeHead(200, { "content-type": "text/plain" }).end(documentText);
    }
    if (path === imagePath) {
      fileRequests.push("image");
      if (req.method !== "GET" || req.headers["x-e2e-host"] !== "smba.trafficmanager.net" ||
          req.headers.authorization !== "Bearer local-token") return json({}, 401);
      return res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from(png, "base64"));
    }
    if (path === "/v1/models/catalog") return json({
      models: [{ slug: model, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.6", contextWindowTokens: 200000 }] }],
      providerAliases: {},
    });
    if (path.endsWith("/decision-model")) {
      const consent = JSON.stringify(JSON.parse(body).stateParts).includes(typedYes);
      return json({ answers: {
        consent: { type: "boolean", probability: consent ? 1 : 0 },
        cancel: { type: "boolean", probability: 0 },
        unrelated: { type: "boolean", probability: 0 },
      } });
    }
    if (path.endsWith("/language-model")) {
      const { prompt, tools = [] } = JSON.parse(body);
      const input = JSON.stringify(prompt.filter(m => m.role === "user").at(-1));
      const fullPrompt = JSON.stringify(prompt);
      prompts.push({ input, fullPrompt, tools: tools.map(tool => tool.name) });
      const held = heldTurns.find(turn => input.includes(turn.question));
      if (held) {
        const timeout = setTimeout(() => held.resolve(false), 30_000);
        const released = await held.promise;
        clearTimeout(timeout);
        if (!released) return json({ error: "Teams test did not release the model turn" }, 504);
      }
      const typed = input.includes(typedRequest) || input.includes(typedYes);
      const schedule = typed ? prompt.at(-1).role === "user" : input.includes("#e2e schedule") && !fullPrompt.includes("weekly-check");
      // Silence is accepted for the unmentioned original and refused once the mention is added.
      const refused = JSON.stringify(prompt.slice(prompt.findLastIndex(m => m.role === "user"))).includes("This message is addressed to you");
      const unneeded = input.includes(lateMention) && !input.includes("answered") && !refused;
      if (unneeded && input.includes("running")) await new Promise(resolve => setTimeout(resolve, 5000));
      const quiet = unneeded || (!quietToolCalled && input.includes(chatter));
      if (quiet && !unneeded) quietToolCalled = true;
      const graphStock = input.includes("Inspect the Graph stock file");
      const stockToolId = graphStock ? "read-graph-stock" : "read-stock";
      const stockPath = (graphStock || input.includes("Inspect the stock file")) && !fullPrompt.includes(stockToolId) &&
        !fullPrompt.includes(graphStock ? graphDocumentText : documentText) && input.match(/\/workspace\/\.eve\/attachments\/[^"]*?stock\.txt/)?.[0];
      const delivery = input.includes("[Scheduled task") ? "inventory" : input.match(/prepare (personal|shared|picture) export/)?.[1];
      const filePath = (delivery === "personal" ? "/workspace/" : "/team/workspace/") + delivery + (delivery === "picture" ? ".png" : ".txt");
      const write = delivery && !fullPrompt.includes("create-" + delivery);
      const deliver = delivery && !fullPrompt.includes("deliver-" + delivery);
      // Cross the real progress threshold before the first tool event.
      if (write && delivery === "personal") await new Promise(resolve => setTimeout(resolve, 31_000));
      const lookup = input.includes("group test") && !fullPrompt.includes("lookup-room");
      const settings = input.includes("group test") && !lookup && !fullPrompt.includes("read-settings");
      const publish = input.includes("publish the stock plan") && !fullPrompt.includes("publish-plan");
      const teamName = input.match(/rename our team to ([A-Z][a-z]+)/)?.[1];
      const rename = teamName && !fullPrompt.includes("rename-" + teamName);
      const goalStart = input.includes(goalRequest) && !fullPrompt.includes("start-goal");
      const goalCheck = input.includes("Continue the approved goal") && !fullPrompt.includes("finish-goal");
      const watch = input.includes(eventRequest) && !fullPrompt.includes("create-order-watch");
      if (watch || goalStart || goalCheck || rename || publish || lookup || settings || schedule || quiet || stockPath || deliver) {
        const frames = [
          watch ? { type: "tool-call", toolCallId: "create-order-watch", toolName: "create_event_trigger", input: JSON.stringify({ kind: "webhook",
            title: "New orders", instruction: "Say which order is new and whether it is paid." }) } :
          goalStart ? { type: "tool-call", toolCallId: "start-goal", toolName: "goal", input: JSON.stringify({ action: "start",
            title: "Shelf count", doneWhen: "Every shelf is counted", plan: ["Count the shelves"], capCredits: 1000 }) } :
          goalCheck && !fullPrompt.includes("ask-goal") ? { type: "tool-call", toolCallId: "ask-goal", toolName: "ask_question", input: JSON.stringify({ question: goalQuestion }) } :
          goalCheck ? { type: "tool-call", toolCallId: "finish-goal", toolName: "goal", input: JSON.stringify({ action: "finish", result: goalResult }) } :
          rename ? { type: "tool-call", toolCallId: "rename-" + teamName, toolName: "workspace_settings", input: JSON.stringify({ action: "update_org", name: teamName, language: "en" }) } :
          publish ? { type: "tool-call", toolCallId: "publish-plan", toolName: "publish_doc", input: '{"title":"Stock plan","markdown":"Count shelf C first."}' } :
          lookup ? { type: "tool-call", toolCallId: "lookup-room", toolName: "list_team_members", input: '{"query":"COLLEAGUE"}' } :
          settings ? { type: "tool-call", toolCallId: "read-settings", toolName: "teams_channel_settings", input: "{}" } :
          write && delivery === "picture" ? { type: "tool-call", toolCallId: "create-picture", toolName: "bash", input: JSON.stringify({ command: drawPicture(filePath) }) } :
          write ? { type: "tool-call", toolCallId: "create-" + delivery, toolName: "write_file", input: JSON.stringify({ filePath, content: documentText }) } :
          deliver ? { type: "tool-call", toolCallId: "deliver-" + delivery, toolName: "send_file", input: JSON.stringify({ path: filePath }) } :
          stockPath ? { type: "tool-call", toolCallId: stockToolId, toolName: "read_file", input: JSON.stringify({ filePath: stockPath }) } :
          quiet ? { type: "tool-call", toolCallId: "quiet-" + prompts.length, toolName: "no_reply", input: "{}" } :
          typed ? { type: "tool-call", toolCallId: "lock-up-" + prompts.length, toolName: "schedule_task",
            // More than 7 days ahead brings the card. A typed yes never approves a data budget.
            input: JSON.stringify({ kind: "once", at: lockUpAt, title: "Lock up", instruction: "Remind the group to lock up." }) } :
          // The data budget brings the approval card.
          { type: "tool-call", toolCallId: "weekly-check", toolName: "schedule_task",
            input: JSON.stringify({ kind: "weekly", weekdays: [1], time: "09:00", title: "Stock check", instruction: "Summarize inventory and send inventory.txt.", aisaBudgetUsd: 1 }) },
          { type: "finish", finishReason: { unified: "tool-calls" }, providerMetadata: { gateway: { cost: "0.000080" } },
            usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } },
        ];
        return res.writeHead(200, { "content-type": "text/event-stream" }).end(frames.map(part => "data: " + JSON.stringify(part) + "\n\n").join(""));
      }
      const revoke = input.includes("membership change");
      if (revoke) guest = true;
      const goalLink = fullPrompt.match(/https:\/\/localhost\/goals\/[\w-]+\?org=[\w-]+/)?.[0];
      const delta = fullPrompt.includes(CONTINUES) ? shelfCount : input.includes("<untrusted-event-payload>") ? eventResult : input.includes(eventRequest) ? eventSaved : input.includes(goalRequest) ? "Goal started: " + goalLink : input.includes("Continue the approved goal") ? "Finished the count" : teamName ? "Rename to " + teamName + " finished" : input.includes("publish the stock plan") ? "Doc published" : held ? held.answer : delivery === "inventory" ? "Inventory ready" : delivery ? "Prepared " + delivery : input.includes("Teams delivered 0 of 1 files") ? "Please attach the file again." :
        input.includes(png) ? "Image received" : graphStock ? "Graph stock received" :
        input.includes("Inspect the stock file") ? "Stock file received" : revoke ? "Do not deliver" : input.includes("private test") ? "Private reply" :
        typed ? typedSaved : fullPrompt.includes("weekly-check") ? "Reminder saved" :
        input.includes(reviewQuestion) ? draftAnswer : input.includes(question) ? "Check shelf B" : input.includes(groupQuestion) ? "The count is at noon" :
        input.includes(lateMention) ? lateAnswer : input.includes("👍") ? "Added the date" : input.includes(recap) ? recapAnswer : input.includes("One more thing") ? "Go ahead" :
        input.includes("group test") ? "Group reply" : "Room reply";
      const parts = [{ type: "text-start", id: "reply" }, { type: "text-delta", id: "reply", delta }, { type: "text-end", id: "reply" },
        { type: "finish", finishReason: { unified: "stop" }, providerMetadata: { gateway: { cost: "0.000080" } },
          usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } }];
      return res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map(part => "data: " + JSON.stringify(part) + "\n\n").join(""));
    }
    if (req.headers.authorization !== "Bearer local-token") return json({}, 401);
    if (path.endsWith("/members/newcomer")) return json(newcomer);
    if (path.endsWith("/members/sender")) return json(member);
    if (path.endsWith("/members/guest")) return json(visitor);
    if (path.endsWith("/members/colleague")) return json(teammate);
    const paged = new URL(path, "http://localhost").pathname.endsWith("/pagedmembers");
    if (paged || path.endsWith("/members")) {
      requests.push({ path, guest });
      const members = guest ? [member, teammate, visitor] : [member, teammate];
      return json(paged ? { members } : members);
    }
    if (path === "/emea/v3/conversations") {
      const { members, isGroup } = JSON.parse(body);
      if (isGroup || members?.length !== 1 || members[0].id !== from.id) return json({}, 400);
      return json({ id: "direct" });
    }
    if (path.endsWith("/reactions/1f440_eyes")) {
      reactions.push(req.method + " " + path.slice("/emea/v3/conversations/".length, -"/reactions/1f440_eyes".length));
      return json({});
    }
    if (path.includes("/activities")) {
      const activity = JSON.parse(body);
      const id = randomUUID();
      const card = req.method === "POST" && cardOf(activity.attachments?.[0]?.content?.actions?.find(action => cardOf(action.data))?.data);
      if (card) unsaved.set(card, await cardRecord(card));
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
      ...local, ...await fileCredentials("TEAMS_FILE"), ...await fileCredentials("TEAMS_GRAPH"), TEAMS_GRAPH_APP_ID: graphAppId, BETTER_AUTH_URL: "https://localhost", TEAMS_APP_ID: appId, TEAMS_APP_PASSWORD: randomUUID(),
      WAKA_FLAG_TEAMS_CHANNEL: team.id, WAKA_FLAG_TEAMS_EXTERNAL_PERMISSIONS: team.id, WAKA_FLAG_WEB_GOALS: team.id,
      WAKA_E2E_TEAMS_ORIGIN: origin, WAKA_E2E_GATEWAY_ORIGIN: origin,
      WAKA_MODEL: model, AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_E2E_BASE_SANDBOX: "1", AISA_API_KEY: "", WAKA_BILLING: "1",
    }, { cleanEnv: true });
    const route = web.url + "/eve/v1/teams";
    const send = async (text, fields = {}, audience = appId) => {
      const card = cardOf(fields.value);
      if (card) await waitFor(async () => await cardRecord(card) !== unsaved.get(card), { message: "the card to be saved" });
      const response = await fetch(route, { method: "POST", headers: {
        authorization: "Bearer " + jwt(audience), "content-type": "application/json",
      }, body: JSON.stringify({ id: randomUUID(), timestamp: new Date().toISOString(), type: "message", channelId: "msteams", serviceUrl, from, recipient: bot,
        conversation: { id: "direct", conversationType: "personal", tenantId: tenant },
        channelData: { tenant: { id: tenant }, ...(fields.conversation?.conversationType === "channel" && { team: { aadGroupId: hostTeam } }) }, text, ...fields }) });
      await response.text();
      return response.status;
    };
    const posted = text => waitFor(() => posts.find(item => item.text === text), { timeout: 50_000, message: text });
    t.assert.equal(await send("ignored", { attachments: [image, document] }, randomUUID()), 401);
    t.assert.equal(await send("ignored", { serviceUrl: "https://smba.trafficmanager.net/amer/" }), 401);
    t.assert.equal(await send("ignored", { conversation: { id: "other", tenantId: randomUUID(), conversationType: "personal" } }), 200);
    t.assert.equal(await send("help", { conversation: { id: "help-dm", conversationType: "personal", tenantId: tenant } }), 200);
    await waitFor(() => posts.some(item => item.text.includes("approval cards appear in the conversation")), { message: "fixed help", timeout: 30_000 });
    t.assert.equal(prompts.length, 0);
    t.assert.equal(await send("private test", { id: "private" }), 200);
    const firstAnswer = await waitFor(() => posts.find(item => item.text?.startsWith("Private reply")), { timeout: 50_000, message: "first private answer" });
    t.assert.equal(firstAnswer.path, "/emea/v3/conversations/direct/activities");
    t.assert.match(firstAnswer.text, /AI.*Check important information.*report.*@/);
    await send("private test", { id: "private" });
    const room = { id: "room", tenantId: tenant, conversationType: "channel", isGroup: true };
    const historyPrefix = "openwaka:teams-history:" + team.id;
    const waitForFollowed = count => waitFor(async () => {
      const rows = await t.query("SELECT count(*)::int AS n FROM chat_state_cache WHERE key_prefix = $1 AND value = '1'", [historyPrefix]);
      return rows[0].n >= count;
    }, { message: "Teams followed conversations: " + count });
    t.assert.equal(await send(contextLine, { id: "ambient", conversation: room, from: bystander }), 200);
    await waitFor(async () => (await t.query("SELECT 1 FROM chat_state_cache WHERE key_prefix = $1 AND value <> '1' LIMIT 1", [historyPrefix])).length,
      { message: "observed Teams channel message" });
    const entities = [{ type: "mention", mentioned: bot, text: "<at>Waka</at>" }];
    await send("<at>Waka</at> room test", { id: "root", conversation: room, entities });
    t.assert.equal((await posted("Room reply")).path, "/emea/v3/conversations/room/activities/root");
    await waitFor(() => reactions.filter(call => call.endsWith(" room/activities/root")).join() === "PUT room/activities/root,DELETE room/activities/root",
      { message: "the working reaction is added and removed" });
    t.assert.equal(prompts.length, 2);
    t.assert.ok(prompts[1].input.includes("room test"));
    t.assert.ok(prompts[1].fullPrompt.includes(contextLine), "the top-level mention sees the previous unmentioned message");
    await waitForFollowed(1);

    const rootPath = "/emea/v3/conversations/room/activities/root";
    const beforeFollow = prompts.length;
    t.assert.equal(await send("Chatter in another thread", { conversation: room, replyToId: "other-root" }), 200);
    t.assert.equal(await send(chatter, { conversation: room, replyToId: "root", from: bystander }), 200);
    const quietCall = await waitFor(() => prompts.slice(beforeFollow).find(call => call.input.includes(chatter)),
      { timeout: 50_000, message: "bystander follow-up reaches the model" });
    t.assert.ok(quietCall.tools.includes("no_reply"), "the model can choose silence for a followed reply");
    t.assert.equal(await send(question, { conversation: room, replyToId: "root" }), 200);
    t.assert.equal((await posted("Check shelf B")).path, rootPath);
    t.assert.equal(prompts.length, beforeFollow + 2, "only the two replies under the followed root reached the model");

    const group = { id: "group", tenantId: tenant, conversationType: "groupChat", isGroup: true };
    t.assert.equal(await send("<at>Waka</at> group test", { id: "group-start", conversation: group, entities, attachments: [{ contentType: "text/html" }] }), 200);
    t.assert.equal((await posted("Group reply")).path, "/emea/v3/conversations/group/activities/group-start");
    const roomTools = ["list_team_members", "teams_channel_settings"];
    for (const tool of roomTools) {
      t.assert.ok(!prompts[0].tools.includes(tool));
      t.assert.ok(prompts[1].tools.includes(tool));
    }
    const result = prompts.at(-1).fullPrompt;
    t.assert.ok(result.includes(colleague.email) && !result.includes(teammate.aadObjectId), "only public contact fields");
    t.assert.ok(result.includes("original_thread") && result.includes("teamConnections"), "read-only posting settings");
    await waitForFollowed(2);
    t.assert.equal(await send(groupQuestion, { id: "group-next", conversation: group }), 200);
    t.assert.equal((await posted("The count is at noon")).path, "/emea/v3/conversations/group/activities/group-next");

    // Editing in the mention sends the request once, with what others said before it. A reaction answers Waka's question.
    const recapGroup = { ...group, id: "recap" };
    const past = minutes => {
      const at = Date.now() - minutes * 60_000;
      return { id: String(at), timestamp: new Date(at).toISOString(), conversation: recapGroup };
    };
    const excerpts = async () => (await t.query("SELECT count(*)::int AS n FROM chat_state_cache WHERE key_prefix = $1 AND value LIKE 'v1:%'", [historyPrefix]))[0].n;
    const questions = async () => (await t.query("SELECT count(*)::int AS n FROM chat_state_cache WHERE key_prefix = $1 AND cache_key LIKE 'question:%'", [historyPrefix]))[0].n;
    const beforeRecap = prompts.length, stored = await excerpts(), asked = await questions();
    t.assert.equal(await send(groupNote, { ...past(3), from: bystander }), 200);
    await waitFor(async () => await excerpts() > stored, { message: "observed group message" });
    const request = past(2);
    t.assert.equal(await send(recap, request), 200);
    const edit = { ...request, type: "messageUpdate", channelData: { tenant: { id: tenant }, eventType: "editMessage" }, entities };
    t.assert.equal(await send("<at>Waka</at> " + recap, edit), 200);
    const recapPost = await posted(recapAnswer);
    t.assert.equal(recapPost.path, "/emea/v3/conversations/recap/activities/" + request.id);
    t.assert.ok(prompts.at(-1).fullPrompt.includes(groupNote), "a group mention sees what others said before it");
    t.assert.equal(await send("<at>Waka</at> " + recap + ".", edit), 200);
    // As with a card, a reaction counts only after Waka has saved the ID of its question.
    await waitFor(async () => await questions() > asked, { message: "the question to be saved" });
    const reaction = { type: "messageReaction", conversation: recapGroup, replyToId: recapPost.id, reactionsAdded: [{ type: "like" }] };
    t.assert.equal(await send(undefined, reaction), 200);
    await posted("Added the date");
    t.assert.equal(await send(undefined, reaction), 200);
    t.assert.equal(await send("<at>Waka</at> One more thing", { conversation: recapGroup, entities }), 200);
    await posted("Go ahead");
    t.assert.equal(prompts.length, beforeRecap + 3, "repeated edits and reactions start nothing");
    t.assert.equal(prompts.at(-1).fullPrompt.split(groupNote).length, 2, "the session receives each background message once");

    // In a followed group the unmentioned message already has a turn. Adding the mention answers it once,
    // whether that turn answered or chose silence before the edit, or is still running.
    for (const name of ["answered", "silent", "running"]) {
      const text = lateMention + name, before = posts.length, turns = prompts.length;
      const sent = { ...past(0), id: String(Date.now()) };
      t.assert.equal(await send(text, sent), 200);
      await waitFor(() => prompts.slice(turns).some(call => call.input.includes(text)), { message: name + " follow-up", timeout: 40_000 });
      if (name !== "running") await new Promise(resolve => setTimeout(resolve, 3000));
      t.assert.equal(await send("<at>Waka</at> " + text, { ...sent, type: "messageUpdate", channelData: edit.channelData, entities }), 200);
      await waitFor(() => posts.slice(before).some(post => post.text === lateAnswer), { message: name + " late mention answer", timeout: 40_000 });
      await new Promise(resolve => setTimeout(resolve, 3000));
      t.assert.deepEqual(posts.slice(before).map(post => [post.path, post.text]),
        [["/emea/v3/conversations/recap/activities/" + sent.id, lateAnswer]], name + " late mention is answered once");
    }

    const stopRoom = { ...room, id: "count-room" };
    const stopThread = { conversation: stopRoom, replyToId: "count-root" };
    const stopPath = "/emea/v3/conversations/count-room/activities/count-root";
    const beforeStop = prompts.length;
    const [firstCount, replacementCount] = heldTurns;
    const askCount = async turn => {
      t.assert.equal(await send("<at>Waka</at> " + turn.question, { ...stopThread, entities }), 200);
      await waitFor(() => prompts.slice(beforeStop).some(call => call.input.includes(turn.question)),
        { message: "model is processing " + turn.question, timeout: 50_000 });
    };
    const stop = { ...stopThread, id: "stop-count" };
    try {
      await askCount(firstCount);
      t.assert.equal(await send("!stop", stop), 200);
      t.assert.equal((await posted("Stopped.")).path, stopPath);
      firstCount.resolve(true);

      await askCount(replacementCount);
      const beforeRetry = requests.length;
      t.assert.equal(await send("!stop", stop), 200);
      await waitFor(() => requests.slice(beforeRetry).some(request => request.path.includes("/count-room/")),
        { message: "the duplicate stop reached Teams admission while the replacement was running" });
      replacementCount.resolve(true);
      t.assert.equal((await posted(replacementCount.answer)).path, stopPath);
      t.assert.equal(await send("!stop", { conversation: stopRoom, replyToId: "idle-root" }), 200);
      t.assert.equal(prompts.length, beforeStop + 2, "only the two count requests reached the model");
    } finally {
      for (const turn of heldTurns) turn.resolve(true);
    }

    await send("<at>Waka</at> #e2e schedule", { id: "schedule", conversation: room, entities });
    // Only an open card can still be approved.
    const approval = p => p.attachments?.[0]?.content?.actions?.some(action => action.data?.choice === "approve");
    const cardLines = p => p.attachments[0].content.body.flatMap(block => block.inlines ? [block.inlines.map(run => run.text).join("")] : []);
    const waiting = "Waiting for Pilot admin to approve or deny.";
    const card = await waitFor(() => posts.find(approval), { message: "approval in the thread", timeout: 40_000 });
    t.assert.equal(card.path, "/emea/v3/conversations/room/activities/schedule");
    t.assert.equal(cardLines(card)[0], waiting);
    t.assert.ok(!posts.some(p => p.path.includes("/direct/") && p.attachments?.length), "an internal room needs no private card");
    const choice = card.attachments[0].content.actions.find(action => action.data?.choice === "approve");
    t.assert.ok(choice);
    const tasks = () => t.query('SELECT id, visibility FROM reminder WHERE "organizationId" = $1', [team.id]);
    t.assert.equal((await tasks()).length, 0);
    // Teams puts the thread into the conversation ID of a click in a channel.
    await send("", { value: choice.data, replyToId: card.id, conversation: { ...room, id: "room;messageid=schedule" } });
    t.assert.equal((await posted("Reminder saved")).path, "/emea/v3/conversations/room/activities/schedule");
    const settledCard = await waitFor(() => posts.find(p => p.path === "/emea/v3/conversations/room/activities/" + card.id), { message: "settled approval" });
    const settledContent = settledCard.attachments[0].content;
    t.assert.deepEqual(settledContent.actions, [], "the card is already where the request was made");
    t.assert.ok(JSON.stringify(settledContent).includes("Stock check"), "the reviewed task stays readable");
    t.assert.equal(settledContent.body.at(-1).inlines[0].text, "Approved by Pilot admin");
    const [task] = await tasks();
    t.assert.equal(task.visibility, "org");
    // A manual occurrence exercises the same recorded thread without waiting for next Monday.
    await t.query(`INSERT INTO reminder_occurrence (id, "reminderId", "scheduledAt", status, trigger)
      VALUES ($1, $2, now(), 'pending', 'manual')`, [randomUUID(), task.id]);
    const tick = await fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" });
    t.assert.equal(tick.status, 200);
    t.assert.equal((await posted("Inventory ready")).path, "/emea/v3/conversations/room/activities/schedule");
    const scheduledCards = posts.filter(p => p.path === "/emea/v3/conversations/room/activities/schedule" && p.attachments?.length && !approval(p));
    t.assert.equal(scheduledCards.length, 1, "exactly one file in the original scheduled thread");
    const scheduledLink = new URL(scheduledCards[0].attachments[0].content.buttons[0].value);
    t.assert.ok(JSON.stringify(scheduledCards[0].attachments).includes("inventory.txt"));

    // Each group message has its own reply anchor. A typed yes to the card from a later message still approves it.
    const typedGroup = { ...group, id: "typed" };
    const typedCards = () => posts.filter(p => p.path === "/emea/v3/conversations/typed/activities/typed-request" && approval(p) && JSON.stringify(p.attachments).includes("Lock up"));
    const lockUps = () => t.query('SELECT id FROM reminder WHERE "organizationId" = $1 AND title = $2', [team.id, "Lock up"]);
    const beforeTyped = posts.length;
    t.assert.equal(await send("<at>Waka</at> room test", { id: "typed-start", conversation: typedGroup, entities }), 200);
    await waitFor(() => posts.slice(beforeTyped).some(p => p.text === "Room reply"), { message: "first group answer", timeout: 40_000 });
    t.assert.equal(await send("<at>Waka</at> " + typedRequest, { id: "typed-request", conversation: typedGroup, entities }), 200);
    await waitFor(() => typedCards().length, { message: "card for the later group message", timeout: 40_000 });
    t.assert.equal((await lockUps()).length, 0);
    t.assert.equal(await send("<at>Waka</at> " + typedYes, { id: "typed-yes", conversation: typedGroup, entities }), 200);
    t.assert.equal((await posted(typedSaved)).path, "/emea/v3/conversations/typed/activities/typed-yes");
    t.assert.equal((await lockUps()).length, 1);
    t.assert.equal(typedCards().length, 1, "the typed yes is enough: no second card");

    // An automation made in the private chat answers there when its event arrives.
    const directPath = "/emea/v3/conversations/direct/activities";
    const secure = user => user.cookies.map(pair => "__Secure-" + pair).join("; ");
    const beforeWatch = posts.length;
    t.assert.equal(await send(eventRequest, { id: "watch-orders" }), 200);
    const watchCard = await waitFor(() => posts.slice(beforeWatch).find(approval), { message: "card for the event automation", timeout: 40_000 });
    t.assert.equal(watchCard.path, directPath);
    t.assert.ok(JSON.stringify(watchCard.attachments).includes("Results go to your private chat · Microsoft Teams"));
    await send("", { value: watchCard.attachments[0].content.actions.find(action => action.data?.choice === "approve").data, replyToId: watchCard.id });
    t.assert.equal((await posted(eventSaved)).path, directPath);
    const setupLink = posts.slice(beforeWatch).find(p => p.path === directPath && p.text?.includes("/webhook-setup/"));
    const { url: eventUrl, secret } = await (await fetch(web.url + "/api" + new URL(setupLink.text.split("\n").at(-1)).pathname + "/reveal",
      { method: "POST", headers: { cookie: secure(admin), origin: "https://localhost" } })).json();
    const order = JSON.stringify({ id: 7, status: "paid" });
    const received = await fetch(web.url + new URL(eventUrl).pathname, { method: "POST", body: order,
      headers: { "x-waka-signature": createHmac("sha256", secret).update(order).digest("hex") } });
    t.assert.equal(received.status, 202);
    t.assert.equal((await posted(eventResult)).path, directPath);
    await waitFor(async () => (await t.query('SELECT status FROM event_handler_run WHERE "organizationId" = $1', [team.id]))[0]?.status === "completed",
      { message: "the event run is finished" });
    t.assert.equal(posts.filter(p => p.text === eventResult).length, 1, "one event, one result");

    // A goal starts in a channel thread once its card there is approved, runs as a web goal and brings its result back there.
    const goalPath = "/emea/v3/conversations/room%3Bmessageid%3Dgoal/activities/goal";
    const goalRows = () => t.query(`SELECT r.id, r.status, r."nextRunAt" IS NOT NULL AS scheduled, c.platform, c."channelId", c."threadRootId"
      FROM reminder r JOIN chat c ON c.id = r."chatId" WHERE r."organizationId" = $1 AND r."capMicros" IS NOT NULL`, [team.id]);
    const beforeGoal = posts.length;
    const goalRoom = { ...room, id: "room;messageid=goal" };
    t.assert.equal(await send("<at>Waka</at> " + goalRequest, { id: "goal", conversation: goalRoom, entities }), 200);
    const goalCard = await waitFor(() => posts.slice(beforeGoal).find(approval), { message: "card for the goal", timeout: 40_000 });
    t.assert.equal(goalCard.path, goalPath);
    t.assert.ok(JSON.stringify(goalCard.attachments).includes("Everyone in the channel or group chat can read what I find."));
    t.assert.equal((await goalRows()).length, 0);
    await send("", { value: goalCard.attachments[0].content.actions.find(action => action.data?.choice === "approve").data, replyToId: goalCard.id, conversation: goalRoom });
    const goalReply = await waitFor(() => posts.find(p => p.text?.startsWith("Goal started: ")), { message: "the turn continues after the card", timeout: 40_000 });
    t.assert.equal(goalReply.path, goalPath);
    const [goalRow] = await goalRows();
    t.assert.equal(goalReply.text, `Goal started: https://localhost/goals/${goalRow.id}?org=${team.id}`);
    t.assert.deepEqual([goalRow.status, goalRow.scheduled, goalRow.platform], ["active", true, "web"]);
    t.assert.ok(goalRow.channelId.startsWith("web:" + goalRow.threadRootId + ":goal-"), "the goal has a web conversation of its own");
    const due = new Date((Math.floor(Date.now() / 60_000) - 1) * 60_000).toISOString();
    await t.query('UPDATE reminder SET "nextRunAt" = $1, "localStart" = $1 WHERE id = $2', [due, goalRow.id]);
    t.assert.equal((await fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" })).status, 200);
    // The check asks first. The owner answers in the private chat, and the room learns only whom the goal waits for.
    const isQuestion = p => p.path === directPath && JSON.stringify(p.attachments ?? []).includes(goalQuestion);
    const questionCard = await waitFor(() => posts.find(isQuestion), { message: "the goal's question in the private chat", timeout: 60_000 });
    t.assert.equal((await posted("The goal **Shelf count** is waiting for Pilot admin.")).path, goalPath);
    const sendAnswer = questionCard.attachments[0].content.actions.find(action => action.title === "Send answer");
    t.assert.equal(await send("", { value: { ...sendAnswer.data, answer: goalAnswer }, replyToId: questionCard.id }), 200);
    const goalPost = await waitFor(() => posts.find(p => p.text?.includes(goalResult)), { message: "the result in the thread where the goal started", timeout: 60_000 });
    t.assert.equal(goalPost.path, goalPath);
    t.assert.equal(goalPost.text, "The goal **Shelf count** is done.\n\n" + goalResult + "\n\n[Open goal](https://localhost/goals/" + goalRow.id + "?org=" + team.id + ")");
    t.assert.equal((await goalRows())[0].status, "completed");
    t.assert.ok(prompts.some(call => call.fullPrompt.includes(goalAnswer)), "the check reads the answer");
    const answeredCard = await waitFor(() => posts.find(p => p.path === directPath + "/" + questionCard.id), { message: "the answered question" });
    t.assert.equal(cardLines(answeredCard).at(-1), "Answer: " + goalAnswer);
    t.assert.equal(posts.filter(p => p.path.includes("/room") && JSON.stringify(p).includes(goalQuestion)).length, 0, "the room never sees the question");
    const goalDecisions = () => t.posthog.events.filter(e => e.event === "waka_approval_resolved" && e.properties.approval_kind === "goal");
    await waitFor(() => goalDecisions().length, { message: "the goal start to be counted" });
    t.assert.deepEqual(goalDecisions().map(e => [e.properties.channel, e.properties.chat_type, e.properties.decision]), [["teams", "group", "accepted"]]);
    t.assert.doesNotMatch(JSON.stringify(goalDecisions()), /Shelf count|shelves/);
    t.assert.deepEqual(fileRequests, [], "shared conversations and wrong audiences never download files");
    t.assert.equal(await send("", { attachments: [image] }), 200);
    t.assert.equal((await posted("Image received")).path, directPath);
    t.assert.deepEqual(fileRequests, ["image"]);
    t.assert.equal(await send("Inspect the stock file", { attachments: [document] }), 200);
    t.assert.equal((await posted("Stock file received")).path, directPath);
    t.assert.deepEqual(fileRequests, ["image", "file-token", "document"]);
    const documentPrompt = prompts.findLast(call => call.input.includes("Inspect the stock file"));
    t.assert.ok(documentPrompt.fullPrompt.includes(documentText), "the model received the document contents");
    t.assert.ok(prompts.some(call => call.input.includes(png)), "the model received the pasted image bytes");

    // The verified member can publish a team Doc from Teams and open it in the console.
    t.assert.equal(await send("publish the stock plan"), 200);
    t.assert.equal((await posted("Doc published")).path, directPath);
    const [plan] = await t.query('SELECT id, visibility FROM doc WHERE "organizationId" = $1 AND title = $2', [team.id, "Stock plan"]);
    t.assert.equal(plan?.visibility, "team");
    const readPlan = user => fetch(web.url + "/api/docs/" + plan.id, { redirect: "manual",
      headers: user ? { cookie: user.cookies.map(pair => "__Secure-" + pair).join("; ") } : {} });
    const reader = await readPlan(admin);
    t.assert.equal(reader.status, 200);
    t.assert.ok((await reader.text()).includes("Stock plan"));
    t.assert.notEqual((await readPlan()).status, 200, "a team Doc needs a web login");
    const settingsTools = ["manage_doc", "run_scheduled_task", "user_settings", "workspace_settings"];
    for (const tool of [...settingsTools, "publish_doc", "read_doc", "usage_balance", "workspace_instructions"]) {
      for (const call of prompts.slice(0, 2)) t.assert.ok(call.tools.includes(tool), tool + " in private and channel turns");
    }

    // An admin changes team settings from Teams. The card is where they ask, and only the admin's own click counts.
    const teamName = async () => (await t.query("SELECT name FROM organization WHERE id = $1", [team.id]))[0].name;
    const settingsRoom = { ...room, id: "room;messageid=settings" };
    const settingsPath = "/emea/v3/conversations/room%3Bmessageid%3Dsettings/activities/settings";
    const askRename = async (name, fields) => {
      const before = posts.length;
      t.assert.equal(await send("rename our team to " + name, fields), 200);
      const card = await waitFor(() => posts.slice(before).find(approval), { message: "card to rename to " + name, timeout: 50_000 });
      t.assert.equal(card.path, fields ? settingsPath : directPath);
      const [heading, change] = cardLines(card).slice(fields ? 1 : 0);
      if (fields) t.assert.equal(cardLines(card)[0], waiting);
      t.assert.equal(heading, "Change settings for the whole team?");
      t.assert.equal(change, "Team name · " + await teamName() + " → " + name);
      const click = (choice, from) => send("", { value: card.attachments[0].content.actions.find(action => action.data?.choice === choice).data, replyToId: card.id, ...(fields && { conversation: fields.conversation }), ...(from && { from }) });
      return { click, finished: () => posted("Rename to " + name + " finished") };
    };
    const originalName = await teamName();
    const approved = await askRename("Harbor", { id: "settings", conversation: settingsRoom, entities });
    t.assert.equal(await approved.click("approve", bystander), 200);
    t.assert.equal((await posted("Only Pilot admin can answer this card.")).path, settingsPath);
    t.assert.equal(await teamName(), originalName, "someone else's click changes nothing");
    await approved.click("approve");
    t.assert.equal((await approved.finished()).path, settingsPath);
    t.assert.equal(await teamName(), "Harbor");
    const denied = await askRename("Meadow");
    await denied.click("deny");
    await denied.finished();
    t.assert.equal(await teamName(), "Harbor", "a denied card changes nothing");
    const outdated = await askRename("Orchard");
    await t.query("UPDATE organization SET name = 'Lantern' WHERE id = $1", [team.id]);
    await outdated.click("approve");
    await outdated.finished();
    t.assert.equal(await teamName(), "Lantern", "a change after the card needs a new approval");
    const beforeMember = posts.length;
    t.assert.equal(await send("<at>Waka</at> rename our team to Quarry", { id: "member-settings", from: bystander, conversation: { ...room, id: "room;messageid=member-settings" }, entities }), 200);
    await posted("Rename to Quarry finished");
    t.assert.ok(!posts.slice(beforeMember).some(p => p.attachments?.length), "a member gets no card");
    t.assert.ok(prompts.at(-1).fullPrompt.includes("Only a team admin"), "the model is told why");
    t.assert.equal(await teamName(), "Lantern");
    await t.query("UPDATE organization SET name = $1 WHERE id = $2", [originalName, team.id]);

    // Without credits a request in a channel waits, and after a top-up Waka goes on in the same thread.
    await continuesAfterTopUp(t, {
      team, origin: web.url,
      ask: () => send("<at>Waka</at> count shelf F", { id: "credits", conversation: { ...room, id: "room;messageid=credits" }, entities }),
      posts: () => posts.filter(p => p.path === "/emea/v3/conversations/room%3Bmessageid%3Dcredits/activities/credits" && p.text).map(p => p.text),
      notice: "I will start on my own if credits arrive within 24 hours.", line: "Credits arrived, I am continuing “count shelf F”.", answer: shelfCount,
    });

    const expired = { ...document, content: { ...document.content, downloadUrl: sharepoint + expiredPath } };
    t.assert.equal(await send("", { attachments: [expired] }), 200);
    t.assert.equal((await posted("Please attach the file again.")).path, directPath);
    t.assert.equal(fileRequests.filter(name => name === "expired").length, 1);
    await send("prepare personal export");
    const progress = "I’m still working on your request. Send !stop to stop it.";
    t.assert.equal((await posted(progress)).path, directPath);
    await posted("Prepared personal");
    t.assert.equal(posts.filter(p => p.text === progress).length, 1);
    const consent = posts.find(p => p.attachments?.[0]?.contentType === "application/vnd.microsoft.teams.card.file.consent");
    t.assert.equal(consent?.path, directPath);
    const attachment = consent.attachments[0];
    t.assert.equal(attachment.name, "personal.txt");
    t.assert.ok(!fileRequests.some(v => v.startsWith("uploaded:")));
    const invoke = {
      type: "invoke", name: "fileConsent/invoke", replyToId: consent.id,
      value: { action: "accept", context: attachment.content.acceptContext, uploadInfo: {
        uploadUrl: sharepoint + "/upload?sig=" + signatureMarker, contentUrl: sharepoint + "/personal/personal.txt",
        uniqueId: randomUUID(), name: attachment.name, fileType: "txt", tenantId: tenant,
      } },
    };
    // Teams must receive its acknowledgment even when OneDrive has not answered yet.
    let ackTimer;
    try {
      const deadline = new Promise(resolve => { ackTimer = setTimeout(() => resolve("waiting for upload"), 10_000); });
      t.assert.equal(await Promise.race([send("", invoke), deadline]), 200);
      t.assert.ok(!fileRequests.some(v => v.startsWith("uploaded:")));
    } finally {
      clearTimeout(ackTimer);
      uploadGate.resolve();
    }
    await waitFor(() => posts.some(p => p.path === directPath && p.attachments?.[0]?.contentType === "application/vnd.microsoft.teams.card.file.info"),
      { message: "OneDrive file card" });
    await send("", invoke);
    t.assert.deepEqual(fileRequests.filter(v => v.startsWith("uploaded:")), ["uploaded:" + documentText]);
    const exportRoom = { ...room, id: "room;messageid=export" };
    await send("<at>Waka</at> prepare shared export", { id: "export", conversation: exportRoom, entities });
    await posted("Prepared shared");
    const pictureRoom = { ...room, id: "room;messageid=picture" };
    await send("<at>Waka</at> prepare picture export", { id: "picture", conversation: pictureRoom, entities });
    await posted("Prepared picture");
    const [picturePreview, pictureOriginal] = posts.filter(p => p.path.endsWith("/activities/picture") && p.attachments?.length).map(p => p.attachments[0]);
    t.assert.equal(picturePreview.contentType, "image/png");
    const shown = Buffer.from(picturePreview.contentUrl.replace("data:image/png;base64,", ""), "base64");
    t.assert.deepEqual([shown.readUInt32BE(16), shown.readUInt32BE(20)], [1024, 640], "a large picture is shown smaller in the chat");
    t.assert.equal(pictureOriginal.content.buttons[0].title, "picture.png", "the original stays available");
    const download = posts.find(p => p.path === "/emea/v3/conversations/room%3Bmessageid%3Dexport/activities/export" && p.attachments?.length);
    t.assert.equal(download?.conversation.id, exportRoom.id);
    t.assert.equal(download?.replyToId, "export");
    t.assert.ok(JSON.stringify(download?.attachments ?? []).includes("shared.txt"));
    const downloadPathname = new URL(download.attachments[0].content.buttons[0].value).pathname;
    const getFile = (user, path = downloadPathname) => fetch(web.url + path, {
      redirect: "manual", headers: user ? { cookie: user.cookies.map(pair => "__Secure-" + pair).join("; ") } : {},
    });
    const inventory = await getFile(colleague, scheduledLink.pathname);
    t.assert.equal(inventory.status, 200);
    t.assert.equal(await inventory.text(), documentText);
    const login = await getFile();
    t.assert.ok([303, 307].includes(login.status));
    t.assert.ok(login.headers.get("location").includes("/login"));
    // Exercise the real post-login navigation. An App Router fetch would read the file twice.
    const page = await t.page(null);
    try {
      await page.route("**/api/auth/**", async route => {
        const response = await route.fetch({ headers: { ...route.request().headers(), origin: "https://localhost" } });
        await route.fulfill({ response });
      });
      const requests = [];
      page.on("request", request => {
        if (new URL(request.url()).pathname === downloadPathname) requests.push(request.resourceType());
      });
      await page.goto(web.url + downloadPathname);
      await page.getByLabel("Work email").waitFor();
      requests.length = 0;
      const after = t.mailCursor();
      await page.getByLabel("Work email").fill(colleague.email);
      await page.getByRole("button", { name: "Continue with email", exact: true }).click();
      const otp = await t.latestSignInCode(colleague.email, { after });
      // Keep even the local one-time code out of the browser recording.
      await page.addStyleTag({ content: 'div:has(> input[autocomplete="one-time-code"]) { opacity: 0 !important; }' });
      const received = page.waitForEvent("download", { timeout: 30_000 });
      await page.getByLabel("Code").fill(otp);
      const saved = await received;
      t.assert.equal(saved.suggestedFilename(), "shared.txt");
      t.assert.equal(await readFile(await saved.path(), "utf8"), documentText);
      const retry = page.getByRole("link", { name: "Retry download" });
      await retry.waitFor();
      t.assert.equal(await retry.getAttribute("href"), downloadPathname);
      t.assert.equal(await page.getByRole("link", { name: "Open workbench" }).getAttribute("href"), "/chat");
      await t.screenshot(page, "teams-file-downloaded", { caption: "After sign-in, the file downloads once and the member can retry or open the workbench." });
      t.assert.deepEqual(requests, ["document"]);
    } finally {
      await page.close();
    }
    const response = await getFile(colleague);
    t.assert.equal(response.status, 200);
    t.assert.equal(await response.text(), documentText);
    const graphStart = prompts.length;
    t.assert.deepEqual(graphRequests, [], "messages without room references made no file access requests");
    t.assert.equal(await send("<at>Waka</at> Inspect the Graph stock file " + graphShare, {
      id: "graph-file", conversation: room, entities, attachments: [{ contentType: "text/html", content: "Inspect the Graph stock file" }],
    }), 200);
    t.assert.equal((await posted("Graph stock received")).path, "/emea/v3/conversations/room/activities/graph-file");
    t.assert.ok(prompts.slice(graphStart).some(call => call.fullPrompt.includes(graphDocumentText)),
      "the model read the bytes returned by the preauthenticated redirect");
    t.assert.deepEqual(graphRequests, ["token", sharePath(graphShare), sharePath(graphShare).replace("/driveItem", "/permission"),
      "/v1.0/drives/drive1/items/item1/content", "download"]);
    t.assert.ok(prompts.slice(graphStart).every(call => !call.fullPrompt.includes(graphShare)), "share URL stays out of prompts");
    const beforeDenied = graphRequests.length;
    const uploadRoom = { ...room, id: "room;messageid=request-file" };
    const uploadPath = "/emea/v3/conversations/room%3Bmessageid%3Drequest-file/activities/request-file";
    const roomRequest = { id: "request-file", conversation: uploadRoom, entities, attachments: [{ contentType: "text/html", content: "Inspect the stock file" }] };
    const questionText = "<at>Waka</at> Inspect the stock file";
    const initial = prompts.length;
    await send(questionText, roomRequest);
    await send(questionText, roomRequest);
    const cards = () => posts.filter(p => p.path === uploadPath && p.attachments?.length);
    const offer = await waitFor(() => cards()[0], { message: "shared attachment upload card" });
    t.assert.equal(cards().length, 1);
    t.assert.deepEqual(graphRequests.slice(beforeDenied).filter(step => step !== "token"),
      [sharePath(deniedShare), sharePath(deniedShare).replace("/driveItem", "/permission")],
      "a share without the required permission falls back before any content request");
    t.assert.equal(prompts.length, initial);
    const uploadUrl = new URL(offer.attachments[0].content.buttons[0].value);
    const endpoint = web.url + "/eve/v1/teams-upload?ticket=" + uploadUrl.pathname.split("/").at(-1);
    t.assert.equal((await fetch(endpoint)).status, 401);
    t.assert.equal((await fetch(endpoint, { headers: { cookie: secure(colleague) } })).status, 404);
    const ownerPage = async locale => {
      const page = await t.page(null, { locale, viewport: { width: 390, height: 850 } });
      await page.context().addCookies(admin.cookies.map(pair => ({
        name: "__Secure-" + pair.split("=")[0], value: pair.slice(pair.indexOf("=") + 1), secure: true,
        domain: "localhost", path: "/",
      })));
      return page;
    };
    for (const [locale, title] of [["zh", "为 Teams 请求添加文件"], ["de", "Dateien für Ihre Teams-Anfrage"],
      ["pt-BR", "Arquivos para sua solicitação no Teams"]]) {
      const mobile = await ownerPage(locale);
      try {
        await mobile.goto(web.url + uploadUrl.pathname);
        await mobile.getByText(title, { exact: true }).waitFor({ timeout: 12000 });
        await mobile.locator('input[type="file"]').waitFor({ state: "attached" });
        t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await t.screenshot(mobile, "teams-upload-" + locale, { caption: "Request, audience and inbox notice at 390 px (" + locale + ")." });
      } finally {
        await mobile.close();
      }
    }
    const uploader = await ownerPage("en");
    try {
      await uploader.route("**/eve/v1/teams-upload?*", async route => {
        const response = await route.fetch({ headers: { ...route.request().headers(), origin: "https://localhost" } });
        await route.fulfill({ response });
      });
      await uploader.goto(web.url + uploadUrl.pathname);
      await uploader.getByText("Inspect the stock file", { exact: false }).waitFor({ timeout: 15000 });
      await uploader.locator('input[type="file"]').setInputFiles({ name: "stock.txt", mimeType: "text/plain", buffer: Buffer.from(documentText) });
      await t.screenshot(uploader, "teams-room-request", { caption: "The original sender sees the request and where the reply will appear." });
      const submitted = uploader.waitForResponse(r => r.url().includes("/eve/v1/teams-upload") && r.request().method() === "POST");
      await uploader.getByRole("button", { name: "Submit files" }).click();
      t.assert.equal((await submitted).status(), 202);
      await uploader.getByText(/Files submitted/).waitFor();
      await t.screenshot(uploader, "teams-room-sent", { caption: "The upload is accepted for the original Teams conversation." });
      const reply = await waitFor(() => posts.find(p => p.path === uploadPath && p.text === "Stock file received"),
        { message: "uploaded file reply on original root", timeout: 40000 });
      t.assert.equal(reply.conversation.id, uploadRoom.id);
      t.assert.equal(reply.replyToId, "request-file");
      t.assert.ok(prompts.slice(initial).some(call => call.fullPrompt.includes(documentText)));
      t.assert.equal((await fetch(endpoint, { headers: { cookie: secure(admin) } })).status, 404);
    } finally {
      await uploader.close();
    }
    const beforeChange = prompts.length;
    await send("<at>Waka</at> membership change", { id: "child", replyToId: "root", conversation: room, entities });
    await waitFor(() => requests.some(r => r.guest), { message: "live audience recheck", timeout: 40_000 });
    t.assert.equal(prompts.length, beforeChange + 1);
    t.assert.equal((await getFile(colleague)).status, 404, "a guest joining blocks further downloads");
    t.assert.equal(posts.filter(p => p.text?.startsWith("Private reply")).length, 1);
    // The guest can read the room, so the answer goes to the requester alone and the room gets one neutral line.
    const moved = await waitFor(() => posts.find(p => p.path === rootPath && p.text?.startsWith("I replied to you privately.")), { message: "note in the room" });
    const undelivered = posts.filter(p => p.text?.includes("Do not deliver"));
    t.assert.deepEqual(undelivered.map(p => p.path), [directPath], "the answer never reaches the room");
    t.assert.match(undelivered[0].text, /^I could not confirm who can read the original conversation/);
    t.assert.deepEqual(posts.filter(p => p.path === rootPath).map(p => p.text), ["Room reply", "Check shelf B", moved.text],
      "the bystander turn posts nothing in the followed thread");
    t.assert.ok(!posts.some(p => p.path.endsWith("/activities/other-root")), "an unrelated thread stays silent");
    const externalRoom = { ...room, id: "partner-channel" };
    const externalPath = "/emea/v3/conversations/partner-channel/activities/partner-root";
    const partnerThread = { conversation: externalRoom, replyToId: "partner-root", entities };
    const beforeReview = prompts.length;
    t.assert.equal(await send("<at>Waka</at> guest question", { ...partnerThread, from: visitor }), 200);
    const beforeDraft = posts.length;
    t.assert.equal(await send("<at>Waka</at> " + reviewQuestion, { ...partnerThread, id: "partner-child" }), 200);
    const preview = await waitFor(() => posts.slice(beforeDraft).find(p =>
      p.attachments?.some(a => a.contentType === "application/vnd.microsoft.card.adaptive" &&
        a.content?.actions?.some(action => action.data?.decision === "post"))),
    { message: "private Teams draft for the requester", timeout: 50_000 });
    t.assert.equal(preview.path, directPath);
    for (const tool of [...roomTools, ...settingsTools, "publish_doc", "read_doc", "usage_balance", "workspace_instructions"]) {
      t.assert.ok(!prompts.at(-1).tools.includes(tool), "external drafts have no " + tool);
    }
    const draftCard = preview.attachments.find(a => a.contentType === "application/vnd.microsoft.card.adaptive").content;
    t.assert.ok(JSON.stringify(draftCard.body).includes(draftAnswer), "the requester sees the draft before posting");
    t.assert.deepEqual(posts.slice(beforeDraft).filter(p => JSON.stringify(p).includes(draftAnswer)), [preview]);
    await waitFor(() => posts.some(p => p.path === externalPath && p.text?.startsWith("I replied to you privately.")), { message: "note in the external thread" });
    t.assert.equal(prompts.length, beforeReview + 1, "only the member's mention reached the model");
    t.assert.ok(prompts[beforeReview].input.includes(reviewQuestion));
    const original = new URL(draftCard.actions.find(a => a.type === "Action.OpenUrl").url);
    t.assert.equal(original.pathname, "/l/message/partner-channel/partner-root");
    t.assert.equal(original.searchParams.get("groupId"), hostTeam);
    t.assert.ok(!JSON.stringify(draftCard.body).includes("partner-channel"));
    const postAction = draftCard.actions.find(a => a.type === "Action.Submit" && a.data?.decision === "post");
    t.assert.ok(postAction);
    const submit = { value: postAction.data, replyToId: preview.id };
    t.assert.equal(await send("", submit), 200);
    t.assert.equal((await posted(draftAnswer)).path, externalPath);
    t.assert.equal(await send("", submit), 200);
    t.assert.equal(posts.filter(p => p.text === draftAnswer).length, 1, "duplicate approval posts the draft only once");
    t.assert.equal(prompts.length, beforeReview + 1, "approval never regenerates the draft");

    const accessUrl = web.url + "/api/orgs/" + team.id + "/channels/teams";
    const cookie = secure(admin);
    const current = await (await fetch(accessUrl, { headers: { cookie } })).json();
    t.assert.equal(current.allowAutoJoin, true);
    const toggle = async (allowAutoJoin, user = admin, connectionId = current.connectionId, origin = "https://localhost") =>
      fetch(accessUrl, { method: "PATCH", headers: { cookie: secure(user), origin, "content-type": "application/json" },
        body: JSON.stringify({ connectionId, allowAutoJoin }) });
    t.assert.equal((await toggle(false, colleague)).status, 403);
    t.assert.equal((await toggle(false, admin, current.connectionId, "https://foreign.example")).status, 403);
    t.assert.equal((await toggle(false, admin, randomUUID())).status, 409);
    t.assert.equal((await toggle("false")).status, 400);
    t.assert.equal((await (await toggle(false)).json()).allowAutoJoin, false);
    const countMembers = async () => (await t.query('SELECT count(*)::int AS n FROM "member" WHERE "organizationId" = $1', [team.id]))[0].n;
    const memberCount = await countMembers();
    const newcomerChat = { from: newcomer, conversation: { id: "new-chat", tenantId: tenant, conversationType: "personal" } };
    const askNewcomer = async () => {
      const before = posts.length;
      t.assert.equal(await send("employee question", newcomerChat), 200);
      return waitFor(() => posts.slice(before).find(p => p.path.endsWith("/new-chat/activities") && p.text),
        { message: "new employee response", timeout: 30_000 });
    };
    const beforeAccess = prompts.length;
    t.assert.match((await askNewcomer()).text, /team admin/);
    t.assert.equal(prompts.length, beforeAccess);
    t.assert.equal(await countMembers(), memberCount);
    t.assert.equal((await (await toggle(true)).json()).allowAutoJoin, true);
    t.assert.equal((await askNewcomer()).text, firstAnswer.text.replace("Private reply", "Room reply"), "new members see the same AI notice on their first answer");
    t.assert.equal(await countMembers(), memberCount + 1);
    t.assert.equal((await (await toggle(false)).json()).allowAutoJoin, false);
    t.assert.equal((await askNewcomer()).text, "Room reply");
    t.assert.equal(await countMembers(), memberCount + 1);
    t.assert.deepEqual(posts.filter(post => post.path.includes("/count-room/")).map(post => [post.path, post.text]),
      [[stopPath, "Stopped."], [stopPath, replacementCount.answer]], "no stale final, duplicate notice, or idle reply");
    t.assert.ok(!prompts.some(call => call.input.includes("!stop")), "stop commands bypass the model");
    await waitFor(() => reactions.every(call => !call.startsWith("PUT ") || reactions.includes("DELETE " + call.slice(4))),
      { message: "every working reaction is removed" });
    t.assert.deepEqual(reactions.filter(call => call.includes("partner-channel")),
      ["PUT partner-channel/activities/partner-child", "DELETE partner-channel/activities/partner-child"], "an external room only sees that Waka is working on the member's question");
    t.assert.ok(prompts.every(call => !call.fullPrompt.includes(signatureMarker)), "the signed URL stays out of model prompts");
    for (const name of ["teams-messages", "teams-messages-eve"]) {
      const log = await readFile(join(t.stack.logDir, name + ".log"), "utf8");
      t.assert.ok(!log.includes(signatureMarker), "the signed URL stays out of the " + name + " log");
    }
  } finally {
    await web?.stop();
    fake.closeAllConnections();
    await new Promise(resolve => fake.close(resolve));
  }
}, { timeout: 420_000 });
