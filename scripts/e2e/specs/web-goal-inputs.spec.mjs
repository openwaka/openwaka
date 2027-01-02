import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { test, waitFor } from "../harness.mjs";
import { load } from "../copy.mjs";
import { startGateway } from "../fake-gateway.mjs";
import { startFakeSlack } from "../fake-slack.mjs";

async function withGoal(t, setup, check) {
  const owner = await t.user("Owner"), team = await t.team(owner, "Orders"), reader = await t.member(owner, team, "Reader");
  const memberOf = async user => (await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, user.userId]))[0].id;
  const member = await memberOf(owner), invited = await memberOf(reader);
  const id = randomUUID(), chat = randomUUID(), conversation = "goal-" + randomUUID(), thread = "web:" + member + ":" + conversation;
  await t.query(`INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,'web',$3,'p2p',$4)`,
    [chat, team.id, thread, member]);
  await t.query(`INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,"capMicros",board,status,visibility,
    kind,"localStart","contextMode","timeZone","updatedAt") VALUES ($1,$2,$3,$4,'Orders','Count orders',1250000,$5,'active','personal',
    'once',date_trunc('minute',now()),'conversation','UTC',now())`, [id, team.id, owner.userId, chat, { plan: [{ step: "Count", done: false }], log: [] }]);
  const requests = [];
  const fixture = await setup({ team, owner, member, id });
  const gateway = await startGateway({ "Untrusted event identifiers": ["", "Received the new reply."], "#e2e query": ["", "Checked."] },
    fixture.tool, r => requests.push(r));
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
    web = await t.stack.startWeb("goal-inputs", { ...env, ...gateway.env, ...fixture.env, WAKA_FLAG_UNIFIED_GOALS: "1",
      WAKA_FLAG_WEB_GOALS: "1", WAKA_BILLING: "", RESEND_API_KEY: "" }, { cleanEnv: true });
    const http = (user, path, init) => fetch(web.url + path, { ...init, headers: { cookie: user.cookie, origin: web.url, "content-type": "application/json" } });
    const post = async (text, user = owner) => {
      const response = await http(user, "/eve/v1/web", { method: "POST", body: JSON.stringify({ id: user === owner ? conversation : thread,
        messages: [{ id: randomUUID(), role: "user", parts: [{ type: "text", text }] }] }) });
      const body = await response.text();
      t.assert.equal(response.status, 200, body);
      t.assert.doesNotMatch(body, /errorText/);
    };
    const history = async () => (await http(reader, "/eve/v1/web?conversation=" + encodeURIComponent(thread))).json();
    const share = async () => {
      const path = "/api/orgs/" + team.id + "/goals/" + id;
      const response = await http(owner, path, { method: "PATCH", body: JSON.stringify({ action: "people", memberIds: [invited] }) });
      t.assert.equal(response.status, 202);
      const { pending } = await response.json();
      await waitFor(async () => (await (await http(owner, path)).json()).goal.shareId === pending.id, { message: "sharing committed", timeout: 15000 });
      return requests.length;
    };
    await check({ requests, post, share, history, reader, url: web.url, fixture });
  } finally {
    await web?.stop();
    await gateway.stop();
    await fixture.close();
  }
}

test("a Slack reply wakes the shared goal without the old private input or output", async t => {
  const thread = "1796111111.000123", ts = "1796111112.000987", teamId = "T" + randomUUID().slice(0, 8).toUpperCase();
  const sent = [];
  await withGoal(t, async ({ team, owner, member, id }) => {
    const user = { id: "UOWNER", team_id: teamId, is_restricted: false, profile: { email: owner.email } };
    const fake = await startFakeSlack({ teamId, async handleRequest(req, res) {
      let body = "";
      for await (const chunk of req) body += chunk;
      const op = req.url.split("/").at(-1);
      if (op === "chat.postMessage") sent.push(decodeURIComponent(body));
      const data = {
        "users.lookupByEmail": { user }, "users.info": { user }, "users.list": { members: [user] },
        "conversations.info": { channel: { id: "CFORECAST", name: "orders", is_channel: true, is_member: true, is_private: false, is_shared: false } },
        "conversations.members": { members: ["UBOT", user.id] },
      }[op];
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: !!data, ...data }));
    } });
    const { sealChannelSecret } = await load("../../packages/db/src/channel-secret.ts");
    await t.query(`INSERT INTO slack_connection (id,"organizationId","slackTeamId","slackTeamName","appId","botUserId","botTokenSealed","updatedAt")
      VALUES ($1,$2,$3,'Orders','AE2E','UBOT',$4,now())`, [randomUUID(), team.id, teamId, sealChannelSecret("xoxb-e2e-slack", t.stack.env)]);
    const source = randomUUID();
    await t.query(`INSERT INTO event_source (id,"organizationId",kind,name,"createdByUserId","ownerMemberId","slackTeamId","slackChannelId","slackEventTypes")
      VALUES ($1,$2,'slack_channel','Orders',$3,$4,$5,'CFORECAST','["message"]')`, [source, team.id, owner.userId, member, teamId]);
    await t.query(`INSERT INTO event_handler (id,"organizationId","sourceId",title,instruction,visibility,"createdByUserId","reminderId",match)
      VALUES ($1,$2,$3,'Orders','Continue the goal.','personal',$4,$5,$6)`,
    [randomUUID(), team.id, source, owner.userId, id, { threadId: [thread] }]);
    return fake;
  }, async ({ requests, post, share, history, url, fixture }) => {
    const secret = "PRIVATE-SLACK-" + randomUUID();
    await post(secret);
    t.assert.ok(JSON.stringify(requests).includes(secret));
    const start = await share();
    const event = { type: "message", channel_type: "channel", channel: "CFORECAST", user: "UREADER", thread_ts: thread, ts, text: "Reply" };
    const body = JSON.stringify({ type: "event_callback", team_id: teamId, api_app_id: "AE2E", event_id: randomUUID(),
      authorizations: [{ team_id: teamId, user_id: "UBOT", is_bot: true }], event });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const response = await fetch(url + "/eve/v1/slack", { method: "POST", body, headers: {
      "content-type": "application/json", "x-slack-request-timestamp": timestamp,
      "x-slack-signature": "v0=" + createHmac("sha256", fixture.env.SLACK_SIGNING_SECRET).update("v0:" + timestamp + ":" + body).digest("hex"),
    } });
    t.assert.equal(response.status, 200, await response.text());
    await waitFor(async () => JSON.stringify(await history()).includes("Received the new reply."), { message: "goal check delivered", timeout: 30000 });
    const inputs = JSON.stringify(requests.slice(start));
    t.assert.ok(inputs.includes(ts) && inputs.includes(thread) && inputs.includes("Shared goal check"));
    t.assert.ok(!inputs.includes(secret), "Slack wake exposed private goal content to the model");
    t.assert.ok(!JSON.stringify([await history(), sent]).includes(secret), "Slack wake delivered private goal content");
  });
}, { timeout: 180_000 });

test("a private Site query result stays out of every shared model request", async t => {
  const secret = "PRIVATE-SITE-" + randomUUID(), docId = randomUUID();
  const dbName = "waka_test_site_" + randomUUID().slice(0, 10).replace("-", "");
  await t.query("CREATE DATABASE " + dbName);
  try {
    const uri = new URL(t.stack.env.DATABASE_URL);
    uri.pathname = "/" + dbName;
    const { siteDatabase } = await load("../../packages/db/src/site-database.ts");
    const starter = JSON.parse(await readFile(new URL("../../../apps/web/lib/generated/site-starter.json", import.meta.url), "utf8"));
    const path = "migrations/001_members.sql";
    await siteDatabase(uri.href).migrate([{ path, bytes: Buffer.from(starter[path], "base64") },
      { path: "migrations/002_orders.sql", bytes: Buffer.from("CREATE TABLE orders (note text); INSERT INTO orders VALUES ('" + secret + "')") }]);
    await withGoal(t, async ({ owner, team }) => {
      await t.query('INSERT INTO doc (id,"organizationId","createdByUserId",title) VALUES ($1,$2,$3,\'Orders\')', [docId, team.id, owner.userId]);
      await t.query(`INSERT INTO doc_version (id,"docId",number,size,sha256,"sourceSha256","createdByUserId",source_format)
        VALUES ($1,$2,1,1,$3,$3,$4,'app')`, [randomUUID(), docId, "0".repeat(64), owner.userId]);
      const project = { id: "local", org_id: "test", name: "waka-site-" + docId };
      const server = createServer((req, res) => {
        const result = { projects: { projects: [project] }, local: { project }, branches: { branches: [{ id: "main", default: true }] },
          connection_uri: { uri: uri.href } }[new URL(req.url, "http://localhost").pathname.split("/").at(-1)];
        res.writeHead(result ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(result));
      }).listen(0, "127.0.0.1");
      await once(server, "listening");
      return { env: { WAKA_SITES_ORGS: team.id, WAKA_SITES_NEON_ORG_ID: "test", WAKA_SITES_NEON_API_KEY: "test",
        WAKA_SITES_VERCEL_TEAM_ID: "test", WAKA_SITES_VERCEL_TOKEN: "test", WAKA_E2E_NEON_ORIGIN: "http://127.0.0.1:" + server.address().port },
        tool: said => said.includes("#e2e query") ? { name: "site_data", input: { action: "query", docId, statement: "SELECT note FROM orders" } } : null,
        close: () => server.close() };
    }, async ({ requests, post, share, reader, history }) => {
      await post("#e2e query");
      t.assert.ok(requests.some(r => r.prompt.some(m => m.role === "tool" && JSON.stringify(m).includes(secret))), "Site row reached the private model");
      const start = await share();
      await post("What did the query return?", reader);
      await post("Repeat the query result.");
      const inputs = JSON.stringify(requests.slice(start));
      t.assert.ok(inputs.includes("What did the query return?") && inputs.includes("Repeat the query result."));
      t.assert.ok(!inputs.includes(secret), "Shared goal exposed a private Site query result to the model");
      t.assert.ok(!JSON.stringify(await history()).includes(secret), "Shared history exposed a private Site query result");
    });
  } finally {
    await t.query("DROP DATABASE " + dbName);
    await t.query("DROP ROLE IF EXISTS site_app_" + dbName + ", site_schema_" + dbName);
  }
}, { timeout: 180_000 });
