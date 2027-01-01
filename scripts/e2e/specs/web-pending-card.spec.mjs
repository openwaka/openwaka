// Exercise real web deliveries, card presses and goal checks. Only the model and connector are fakes.
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { startGateway } from "../fake-gateway.mjs";
import { test, waitFor } from "../harness.mjs";
import { DEFAULT_WORKSPACE_MODEL_ID } from "../../../apps/web/lib/default-model.ts";

const actionId = "e2e_shop.publish_report";
const question = "Which region should I use?";
const kinds = ["owner-question", "check-question", "owner-approval", "check-approval", "main-approval", "main-question"];
const typed = ["owner-typed-approval", "check-typed-approval"];
const endings = ["check-stop-approval", "owner-expired-approval", "check-complete-approval", "check-transfer-approval", "owner-replace-approval", "main-deny-approval"];
const result = kind => "Completed " + kind + ".";
const text = item => item.parts.map(p => p.text ?? "").join("");
const log = (name, what, stats) => console.log(name, what, JSON.stringify(stats));

async function conversationFor(t, web, kind) {
  const owner = await t.user("Goal owner"), team = await t.team(owner, "History " + kind);
  const memberOf = async user => (await t.query('SELECT id FROM member WHERE "organizationId"=$1 AND "userId"=$2', [team.id, user.userId]))[0].id;
  const member = await memberOf(owner);
  const main = kind.startsWith("main");
  const id = randomUUID(), chat = randomUUID(), conversation = main ? "chat" : "goal-" + randomUUID();
  const thread = "web:" + member + ":" + conversation;
  const check = kind.startsWith("check"), approval = kind.includes("approval");
  if (approval) await t.api(owner, "/api/orgs/" + team.id + "/connectors/e2e_shop/api-key", {
    method: "POST", body: { scope: "team", apiKey: "fixture", label: "Test shop" },
  });
  if (!main) await t.query('INSERT INTO chat (id,"organizationId",platform,"channelId","chatType","threadRootId") VALUES ($1,$2,$3,$4,$5,$6)',
    [chat, team.id, "web", thread, "p2p", member]);
  if (!main) await t.query(`INSERT INTO reminder (id,"organizationId","createdByUserId","chatId",title,instruction,"capMicros",board,status,visibility,
    kind,"localStart","contextMode","timeZone","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,1250000,$7,'active','personal',
    'once',date_trunc('minute',now()),'conversation','UTC',now())`,
  [id, team.id, owner.userId, chat, "Regional data", kind, JSON.stringify({ doneWhen: kind, plan: [{ step: "Compare regions", done: false }], log: [] })]);
  const path = "/api/orgs/" + team.id + "/goals/" + id;
  const history = async (user = owner, status = 200) => {
    const url = web.url + "/eve/v1/web?conversation=" + encodeURIComponent(user === owner ? conversation : thread);
    const res = await fetch(url, { headers: { cookie: user.cookie } });
    t.assert.equal(res.status, status);
    return res.json();
  };
  const post = async (words, metadata, user = owner) => {
    const response = await fetch(web.url + "/eve/v1/web", { method: "POST", headers: { cookie: user.cookie, "content-type": "application/json" },
      body: JSON.stringify({ id: user === owner ? conversation : thread, messages: [{ id: randomUUID(), role: "user", parts: [{ type: "text", text: words }], metadata }] }),
      signal: AbortSignal.timeout(30_000) });
    const body = await response.text();
    t.assert.doesNotMatch(body, /errorText/);
    return response.status;
  };
  const change = (action, data = {}, user = owner) => t.api(user, path, { method: "PATCH", body: { action, ...data } });
  const executions = () => t.connector.executions.filter(x => x.userId === team.id && x.actionId === actionId).length;
  const url = web.url + (main ? "/chat" : "/goals/" + id);
  return { id, memberOf, owner, thread, team, check, approval, kind, history, post, change, executions, url };
}

// Copy a real SDK message to reach 499 rows cheaply. Every write at and over the limit uses the channel.
async function seed(t, g) {
  const count = await size(t, g);
  await t.query(`INSERT INTO chat_state_lists (key_prefix, list_key, value)
    SELECT key_prefix, list_key, replace(replace(value, 'note-1', 'note-' || n), 'Update 1', 'Update ' || n)
    FROM chat_state_lists CROSS JOIN generate_series(2, $2::int) n
    WHERE key_prefix='web' AND list_key=$1 AND value::jsonb->>'id'='note-1' ORDER BY n`,
  ["msg-history:" + g.thread, 500 - count]);
  t.assert.equal(await size(t, g), 499);
  return { thread: g.thread, from: 501 - count, to: 501 };
}

async function size(t, g) {
  return (await t.query("SELECT count(*)::int AS n FROM chat_state_lists WHERE key_prefix='web' AND list_key=$1",
    ["msg-history:" + g.thread]))[0].n;
}

async function append(t, ranges) {
  await promisify(execFile)(process.execPath, ["--import", "tsx", "--eval", `
    const { loadWebChannel } = require("./agent/lib/web-channel-fixture.ts");
    loadWebChannel().then(async () => {
      const { appendReply } = require("./agent/channels/web.ts");
      await Promise.all(JSON.parse(process.argv[1]).map(async ({ thread, from, to }) => {
        for (let n = from; n <= to; n++) await appendReply(thread, "note-" + n, "Update " + n);
      }));
      await require("@waka/db").db.$client.end();
    }).catch(error => { console.error(error); process.exitCode = 1; });
  `, JSON.stringify(ranges)], {
    cwd: fileURLToPath(new URL("../../../apps/web/", import.meta.url)), env: t.stack.env, timeout: 30_000,
  });
}

async function rolled(t, g) {
  const { messages, openCard } = await g.history();
  t.assert.equal(openCard?.text, text(g.card));
  t.assert.equal(await size(t, g), 500);
  t.assert.deepEqual(messages.map(m => m.id), Array.from({ length: 500 }, (_, i) => "note-" + (i + 2)));
  log(g.kind, "retained", { count: messages.length, first: messages[0].id, last: messages.at(-1).id });
}

async function snapshot(t, g, step) {
  if (step === "initial") await g.page.goto(g.url);
  else if (step === 1 && g.kind === "main-question") {
    // Refresh an already open tab without replacing the page.
    await g.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  } else await g.page.reload();
  if (step === "initial") await g.buttons.first().waitFor({ timeout: 20_000 });
  else await g.page.getByText("Update " + step, { exact: true }).first().waitFor({ timeout: 20_000 });
  // The goal list and details beside the conversation also name what the goal waits for.
  const body = await g.page.locator(g.kind.startsWith("main") ? "body" : '[data-slot="goals-side-chat"]').innerText();
  const n = await g.buttons.count();
  log(g.kind, step, { buttons: n, question: body.includes(question), details: body.includes("Stock report"), expired: body.includes("No longer needed") });
  if ((g.kind === "owner-approval" && [1, 501].includes(step)) || (g.kind === "owner-question" && step === 1)) {
    for (const width of [1440, 390]) {
      await g.page.setViewportSize({ width, height: width === 1440 ? 960 : 844 });
      await t.screenshot(g.page, g.kind + "-" + step + "-" + width, { fullPage: false, caption: g.approval
        ? "The approval still names the account and report and offers all three choices." : "Both regions and their descriptions remain available." });
    }
  }
  for (const phrase of g.approval ? ["Test shop (team)", "Stock report", ...(g.check ? [] : ["Always approve this tool"])] : [question, "Northern area", "Southern area"])
    t.assert.equal(body.split(phrase).length - 1, 1, g.kind + " " + phrase);
  t.assert.ok(!body.includes("No longer needed"));
  t.assert.equal(n, 2, g.kind);
  for (const button of await g.buttons.all()) t.assert.ok(await button.isEnabled());
}

async function open(t, web, goals) {
  const checks = goals.filter(g => g.check);
  // Warm-up can cross a minute boundary. Each one-off check is due at its original UTC slot.
  await t.query(`UPDATE reminder SET "nextRunAt"="localStart" WHERE id=ANY($1)`, [checks.map(g => g.id)]);
  await Promise.all([
    fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" }).then(r => t.assert.equal(r.status, 200)),
    ...goals.map(async g => {
      if (!g.check) t.assert.equal(await g.post(g.kind), 200);
      g.card = await waitFor(async () => (await g.history()).messages.find(m => text(m).includes("<!--waka-answers:")), { timeout: 30000, message: g.kind });
      const [interactionId, optionId, ...rest] = JSON.parse(decodeURIComponent(text(g.card).match(/<!--waka-answers:(.*?)-->/)[1]));
      g.submit = (user, deny = false) => g.post("[waka:answer:" + encodeURIComponent(interactionId) + "] " + (deny ? "Deny" : g.approval ? "Approve" : "North"),
        { answer: { interactionId, optionId: deny ? rest.at(-1) : optionId } }, user);
      if (g.page) {
        g.buttons = g.page.getByRole("button", { name: g.approval ? /^Approve$|^Deny$/ : /North|South/ });
        await snapshot(t, g, "initial");
      }
    }),
  ]);
  await append(t, goals.map(g => ({ thread: g.thread, from: 1, to: 1 })));
}

async function permissions(t, g) {
  const peer = await t.member(g.owner, g.team, "Contributor");
  const reader = await t.member(g.owner, g.team, "Reader");
  await g.change("people", { memberIds: [await g.memberOf(peer)] });
  await g.history(reader, 404);
  t.assert.equal(await g.submit(reader), 404);
  await g.change("visibility", { visibility: "org" });
  for (const person of [peer, reader]) {
    const h = await g.history(person);
    t.assert.equal(h.openCard, undefined);
    t.assert.ok(!JSON.stringify(h).includes("Stock report"));
    t.assert.equal(await g.submit(person), 403);
    const page = await t.page(person);
    await page.goto(g.url);
    await page.getByText("Update 501", { exact: true }).waitFor();
    t.assert.equal(await page.getByRole("button", { name: /^Approve$|^Deny$|Always approve/ }).count(), 0);
    t.assert.equal(await page.getByText(/Stock report/).count(), 0);
    await page.close();
  }
  log(g.kind, "permissions", { outsider: 404, participant: 403, reader: 403 });
}

async function ended(t, g) {
  t.assert.equal((await g.history()).openCard?.id, g.card.id);
  if (g.kind.includes("transfer")) {
    const peer = await t.member(g.owner, g.team, "New owner");
    const memberId = await g.memberOf(peer);
    await g.change("people", { memberIds: [memberId] });
    await g.change("offer", { memberId });
    await g.change("accept", {}, peer);
  } else if (g.kind.includes("replace")) t.assert.equal(await g.post("Change the title first"), 200);
  else if (g.kind.includes("deny")) t.assert.equal(await g.submit(g.owner, true), 200);
  else if (g.kind.includes("expired")) {
    await t.query("UPDATE chat_state_cache SET expires_at=now()-interval '1 day' WHERE key_prefix='web' AND cache_key=$1", ["prompt:" + g.thread]);
  } else if (g.kind.includes("stop")) await g.change("stop");
  // The page's complete command pauses a goal. A finished check records completed.
  else await t.query(`UPDATE reminder SET status='completed', "nextRunAt"=NULL WHERE id=$1`, [g.id]);
  const h = await g.history();
  t.assert.equal(h.openCard, undefined, g.kind);
  t.assert.equal(await g.submit(), 409, g.kind);
  t.assert.equal(g.executions(), 0);
  if (g.kind.includes("replace")) {
    const original = h.messages.find(m => m.id === g.card.id);
    t.assert.ok(original?.metadata.superseded);
    t.assert.ok(h.messages.some(m => m.id !== g.card.id && text(m).includes("<!--waka-answers:")), "a replacement card");
  }
  if (g.kind.includes("deny") || g.kind.includes("stop") || g.kind.includes("replace")) {
    const page = await t.page(g.owner);
    await page.goto(g.url);
    await page.getByText("Update 1", { exact: true }).first().waitFor();
    t.assert.equal(await page.getByRole("button", { name: /^Approve$/ }).count(), g.kind.includes("replace") ? 1 : 0);
    await page.close();
  }
  log(g.kind, "closed", { replay: 409, executions: 0 });
}

// A restored card must not give typed words new authority over a check.
async function typeApproval(t, g) {
  const page = await t.page(g.owner);
  await page.goto(g.url);
  await page.getByRole("button", { name: "Approve", exact: true }).waitFor();
  const box = page.locator("textarea[name=message]").first();
  await box.fill("Approve");
  const reply = page.waitForResponse(r => r.url().endsWith("/eve/v1/web") && r.request().method() === "POST");
  await box.press("Enter");
  t.assert.equal((await reply).request().postDataJSON().messages.at(-1).metadata?.open, undefined);
  await waitFor(async () => (await g.history()).messages.some(m => text(m).includes(result(g.kind))), { message: g.kind });
  t.assert.equal(g.executions(), g.check ? 0 : 1);
  log(g.kind, "typed", { executions: g.executions() });
  await page.close();
}

async function choose(t, g) {
  const pages = [g.page];
  if (g.kind === "owner-approval") {
    const other = await t.page(g.owner, { viewport: { width: 390, height: 844 } });
    await other.goto(g.url);
    await other.getByRole("button", { name: "Approve", exact: true }).waitFor();
    pages.push(other);
  }
  // Hold both independent requests until both devices have actually clicked.
  const gate = Promise.withResolvers();
  let ready = 0;
  const statuses = await Promise.all(pages.map(async page => {
    await page.route("**/eve/v1/web", async route => {
      if (route.request().method() === "POST") {
        if (++ready === pages.length) gate.resolve();
        await gate.promise;
      }
      await route.continue();
    });
    const reply = page.waitForResponse(r => r.url().endsWith("/eve/v1/web") && r.request().method() === "POST");
    await page.getByRole("button", { name: g.approval ? /^Approve$/ : /North/ }).first().click();
    return (await reply).status();
  }));
  t.assert.deepEqual(statuses.sort(), pages.length === 2 ? [200, 409] : [200]);
  const h = await waitFor(async () => {
    const h = await g.history();
    return h.messages.some(m => text(m).includes(result(g.kind))) && h;
  }, { message: "continued " + g.kind, timeout: 20000 });
  t.assert.equal(h.openCard, undefined);
  t.assert.equal(h.messages.filter(m => text(m).includes(result(g.kind))).length, 1);
  t.assert.equal(g.executions(), g.approval ? 1 : 0);
  t.assert.equal(await g.submit(), 409);
  await g.page.reload();
  await g.page.getByText(result(g.kind), { exact: true }).first().waitFor({ timeout: 10000 });
  t.assert.equal(await g.buttons.count(), 0);
  log(g.kind, "answered", { statuses, executions: g.executions(), replies: 1 });
}

async function pending(t, web, goals) {
  const live = goals.filter(g => g.page);
  await open(t, web, goals);
  await Promise.all(goals.map(g => g.page ? snapshot(t, g, 1) : typed.includes(g.kind) ? typeApproval(t, g) : ended(t, g)));
  const ranges = await Promise.all(live.map(g => seed(t, g)));
  await append(t, ranges.map(r => ({ ...r, to: r.from })));
  await Promise.all(live.map(async (g, i) => {
    t.assert.equal(await size(t, g), 500);
    await snapshot(t, g, ranges[i].from);
  }));
  await append(t, ranges.map(r => ({ ...r, from: r.from + 1 })));
  await Promise.all(live.map(async g => {
    await rolled(t, g);
    await snapshot(t, g, 501);
    if (g.kind === "owner-approval") await permissions(t, g);
    if (g.kind === "check-approval") {
      await g.change("pause");
      await g.page.reload();
      await g.page.getByText(/Stock report/).first().waitFor({ timeout: 20_000 });
      t.assert.equal(await g.buttons.count(), 0);
      t.assert.equal(await g.submit(), 409);
      log(g.kind, "paused", { buttons: 0, replay: 409 });
      await g.change("resume");
      await snapshot(t, g, 501);
    }
    await choose(t, g);
  }));
}

test("web pending cards keep their controls after later messages and history rollover", async t => {
  t.connector.addActions([{ actionId, service: "e2e_shop", operationType: "write", description: "Publish a report.",
    inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"], additionalProperties: false } }]);
  const cases = [...kinds, ...endings, ...typed];
  const answers = Object.fromEntries(cases.map(kind => [kind, ["", result(kind)]]));
  const gateway = await startGateway(answers, said => {
    const kind = cases.find(k => said.includes(k));
    if (kind) return kind.includes("approval")
      ? { name: "integration_execute", input: { actionId, scope: "team", language: "en", input: { title: "Stock report" } } }
      : { name: "ask_question", input: { question, options: [{ label: "North", description: "Northern area" }, { label: "South", description: "Southern area" }] } };
    return null;
  });
  let web;
  const goals = [];
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
    web = await t.stack.startWeb("pending-card", { ...env, ...gateway.env, WAKA_MODEL: DEFAULT_WORKSPACE_MODEL_ID,
      WAKA_FLAG_UNIFIED_GOALS: "1", WAKA_FLAG_WEB_GOALS: "1", WAKA_BILLING: "", RESEND_API_KEY: "" }, { cleanEnv: true });
    goals.push(...await Promise.all(cases.map(kind => conversationFor(t, web, kind))));
    // Initialize the shared browser once before creating the other isolated contexts.
    const page = g => t.page(g.owner, { viewport: { width: 1440, height: 960 } });
    goals[0].page = await page(goals[0]);
    await Promise.all(goals.slice(1, kinds.length).map(async g => { g.page = await page(g); }));
    // The first visit compiles the goal page, the chat and their API routes. Keep that out of the 20-second waits.
    // Use a separate person and empty goal, so each tested card must still show on its conversation's first open.
    const empty = await conversationFor(t, web, "warm-up");
    const warmUp = await page(empty);
    await warmUp.goto(empty.url);
    await warmUp.getByText("Regional data").first().waitFor({ timeout: 90_000 });
    await warmUp.goto(web.url + "/chat");
    await warmUp.getByRole("textbox").first().waitFor({ timeout: 90_000 });
    await warmUp.waitForLoadState("networkidle");
    await warmUp.close();
    await pending(t, web, goals);
  } finally {
    if (goals.length) await t.query('UPDATE reminder SET status=\'cancelled\',"nextRunAt"=NULL WHERE id=ANY($1)', [goals.map(g => g.id)]);
    await web?.stop();
    await gateway.stop();
  }
}, { timeout: 240_000 });
