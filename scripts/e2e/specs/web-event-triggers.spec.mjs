import { createHmac, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, waitFor } from "../harness.mjs";

async function shot(t, page, name, caption, directory = "/tmp/openwaka-event-triggers-screenshots") {
  await mkdir(directory, { recursive: true });
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const file = await t.screenshot(page, name, { caption });
  await copyFile(file, directory + "/" + name + ".png");
}

async function openHandlers(page, chinese = false, title = /Flag delayed orders/) {
  await page.goto("/reminders");
  if (!chinese) await page.getByRole("tab", { name: "Calendar" }).click();
  await page.getByRole("combobox", { name: chinese ? "范围" : "Scope", exact: true }).click();
  await page.getByRole("option", { name: chinese ? "事件处理器" : "Event handlers" }).click();
  await page.getByRole("tab", { name: chinese ? "列表" : "List", selected: true }).waitFor();
  if (title) await page.getByRole("button", { name: title }).click();
}

/** Run a second web server that counts model calls, so a check can post webhooks to it. */
async function withWebhooks(t, check) {
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
  const model = fileURLToPath(new URL("../count-model-calls.mjs", import.meta.url));
  const log = join(env.WAKA_LOCAL_BLOB_DIR, "..", "event-model.log");
  const web = await t.stack.startWeb("web-events", {
    ...env, NODE_OPTIONS: env.NODE_OPTIONS + " --import=" + model,
    WAKA_E2E_FAKE_MODEL: "1", WAKA_E2E_MODEL_LOG: log,
    WAKA_MODEL: "local/events", WAKA_MODEL_CONTEXT_TOKENS: "200000", AI_GATEWAY_API_KEY: "local-only",
  }, { cleanEnv: true });
  try {
    await check({
      origin: web.url,
      post: (url, body, headers) => fetch(web.url + url.pathname + url.search, { method: "POST", body: JSON.stringify(body), headers }),
      modelCalls: async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).length,
    });
  } finally {
    await web.stop();
  }
}

/** Wait until a handler has settled this many runs and return the latest. */
function settledRun(t, handlerId, count = 1) {
  return waitFor(async () => {
    const runs = await t.query(
      `SELECT status, "turnMessageId", "errorMessage" FROM event_handler_run
       WHERE "handlerId" = $1 AND status IN ('completed', 'failed', 'skipped') ORDER BY "createdAt"`, [handlerId]);
    return runs.length === count && runs.at(-1);
  }, { message: "event run settlement", timeout: 60_000 });
}

test("event handlers in list view, member controls and one-time setup", async t => {
  const owner = await t.user("Robin");
  const team = await t.team(owner, "Sales");
  const path = "/api/orgs/" + team.id + "/event-triggers";
  const add = (title, authMode) => t.api(owner, path, {
    method: "POST", body: { name: "Online orders", title, instruction: "Flag orders that take more than a week to arrive.", authMode },
  });
  const first = await add("Flag delayed orders", "hmac_sha256");
  const other = await add("Prepare a packing summary", "shared_token");
  await t.query('UPDATE event_handler SET "lastError" = $1, "lastRunAt" = now() WHERE id = $2', ["The order service was unavailable.", first.handlerId]);
  const page = await t.page(owner);
  await openHandlers(page);
  await page.getByText("Handler error", { exact: true }).waitFor();
  await page.getByText("On event", { exact: true }).first().waitFor();
  await shot(t, page, "01-handlers", "The list shows the source, status, instructions and last error.");
  await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["zh", owner.userId]);
  const mobile = await t.page(owner, { locale: "zh", viewport: { width: 375, height: 812 } });
  await openHandlers(mobile, true);
  await mobile.getByText("处理器错误", { exact: true }).waitFor();
  t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await shot(t, mobile, "02-mobile-zh", "The same controls fit a 375 px screen in Chinese.");

  await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["en", owner.userId]);
  for (const action of ["Pause", "Resume"]) {
    await page.getByRole("button", { name: action, exact: true }).click();
    await page.getByText("Event handler " + action.toLowerCase() + "d", { exact: true }).waitFor();
  }
  await page.getByRole("button", { name: "New setup link" }).click();
  const link = await page.getByRole("link", { name: "Open setup link" }).getAttribute("href");
  const setup = await t.page(owner);
  await setup.goto(new URL(first.setupUrl).pathname);
  await setup.getByText("Setup link not found").waitFor();
  await setup.goto(new URL(link).pathname);
  const reveal = setup.getByRole("button", { name: "Reveal credential" });
  await reveal.waitFor();
  await shot(t, setup, "03-reveal", "Reading the setup page leaves the credential sealed.");
  // Keep disposable credentials out of recordings and failure screenshots.
  await setup.addStyleTag({ content: "code { color: transparent !important }" });
  await reveal.click();
  await setup.getByText("Signing secret", { exact: true }).waitFor();
  t.assert.match(await setup.locator("code").last().innerText(), /^[a-f0-9]{64}$/);
  await setup.reload();
  await setup.getByText("Setup link expired").waitFor();
  t.assert.equal(await reveal.count(), 0);
  await shot(t, setup, "04-used", "Reloading a used link cannot reveal the credential again.");

  await setup.goto(new URL(other.setupUrl).pathname);
  await setup.addStyleTag({ content: "code { color: transparent !important }" });
  await reveal.click();
  const url = new URL(await setup.locator("code").innerText());
  t.assert.ok(url.searchParams.has("token"));
  await setup.reload();
  await setup.getByText("Setup link expired").waitFor();
  await withWebhooks(t, async ({ post, modelCalls }) => {
    const before = await modelCalls();
    t.assert.equal((await post(new URL(url.pathname, url), { order: "PONG-ORDER" })).status, 401);
    t.assert.equal((await post(url, { order: "PONG-ORDER" })).status, 202);
    const run = await settledRun(t, other.handlerId);
    t.assert.equal(run.status, "completed");
    t.assert.ok(run.turnMessageId);
    // The script handler test relies on this counter seeing agent handlers.
    t.assert.ok(await modelCalls() > before);
  });
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor();
  await shot(t, page, "05-delete", "Deleting one handler keeps the event source.");
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByText("Event handler deleted", { exact: true }).waitFor();
  const remaining = await t.api(owner, path);
  t.assert.equal(remaining.items.length, 1);
  t.assert.equal(remaining.sources.length, 2);
}, { timeout: 240_000 });

test("a Teams channel listener shows its channel to its creator only", async t => {
  const owner = await t.user("Robin");
  const team = await t.team(owner, "Sales");
  const [{ id: memberId }] = await t.query('SELECT id FROM member WHERE "userId" = $1 AND "organizationId" = $2', [owner.userId, team.id]);
  const id = "teams-" + team.id;
  await t.query(`INSERT INTO event_source (id, "organizationId", kind, name, "ownerMemberId", "createdByUserId", "teamsChannelId")
    VALUES ($1, $2, 'teams_channel', $3, $4, $5, '19:example@thread.tacv2')`, [id, team.id, "Support › Service status and incidents", memberId, owner.userId]);
  await t.query(`INSERT INTO event_handler (id, "organizationId", "sourceId", title, instruction, visibility, "createdByUserId")
    VALUES ($1, $2, $1, 'Report outages', 'Tell me what broke and who reported it.', 'personal', $3)`, [id, team.id, owner.userId]);
  const page = await t.page(owner, { viewport: { width: 375, height: 812 } });
  await openHandlers(page, false, /Report outages/);
  await page.getByText("Teams Support › Service status and incidents", { exact: true }).waitFor();
  t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  t.assert.equal(await page.getByRole("button", { name: "New setup link" }).count(), 0);
  await shot(t, page, "06-teams-listener", "A Teams listener shows its team and channel on a phone.");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.getByText("Event handler paused", { exact: true }).waitFor();
  const other = await t.member(owner, team, "Kim");
  await t.query('UPDATE member SET role = $1 WHERE "userId" = $2', ["admin", other.userId]);
  t.assert.deepEqual((await t.api(other, "/api/orgs/" + team.id + "/event-triggers")).items, []);
}, { timeout: 180_000 });

test("a script handler created in the console runs in a sandbox without a model", async t => {
  const capture = (page, name, caption) => shot(t, page, name, caption, "/tmp/openwaka-event-script-screenshots");
  const script = `import json, sys

event = json.load(sys.stdin)
if event["total"] >= 100:
    print("**Large order** " + event["id"] + "\\n\\nTotal: $" + str(event["total"]))`;
  const owner = await t.user("Robin");
  const team = await t.team(owner, "Sales");
  const path = "/api/orgs/" + team.id + "/event-triggers";
  await t.api(owner, path, { method: "POST", body: {
    name: "Online orders", title: "Flag delayed orders", instruction: "Flag orders that take more than a week to arrive.",
  } });

  const page = await t.page(owner);
  await openHandlers(page, false, null);
  await page.getByRole("button", { name: "New handler" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Title").fill("Large order alert");
  await form.getByLabel("What should Waka do?").fill("Tell me about orders of $100 or more.");
  t.assert.equal(await form.getByLabel("Python script").count(), 0);
  await form.getByRole("tab", { name: "Script" }).click();
  const save = form.getByRole("button", { name: "Create handler" });
  t.assert.ok(await save.isDisabled());
  t.assert.match(await form.getByLabel("Python script").getAttribute("placeholder"), /sys\.stdin[\s\S]*print\(/);
  await capture(page, "01-create-empty-script", "Choosing Script adds a Python field with a short example.");
  await form.getByLabel("Python script").fill(script);
  await capture(page, "02-create-script", "The script keeps its indentation in a monospace field.");
  await save.click();
  await page.getByText("Event handler created", { exact: true }).waitFor();
  await form.waitFor({ state: "hidden" });
  const link = await page.getByRole("link", { name: "Open setup link" }).getAttribute("href");
  const code = page.getByLabel("Python script");
  t.assert.equal(await code.innerText(), script);
  t.assert.equal(await code.evaluate(element => element.tagName), "PRE");
  const row = title => page.getByRole("button", { name: title });
  await row(/Large order alert.*Script/).waitFor();
  await row(/Flag delayed orders.*Agent/).waitFor();
  await capture(page, "03-script-handler", "The new handler opens with its read-only script and setup link.");

  const { items } = await t.api(owner, path);
  const { id } = items.find(item => item.handlerType === "script");
  const { url, secret } = await t.api(owner, "/api/webhook-setup/" + link.split("/").at(-1) + "/reveal", { method: "POST" });
  await withWebhooks(t, async ({ post, modelCalls }) => {
    const before = await modelCalls();
    const send = body => post(new URL(url), body, {
      "X-Waka-Signature": createHmac("sha256", secret).update(JSON.stringify(body)).digest("hex"),
    });
    t.assert.equal((await send({ id: "A-1042", total: 480 })).status, 202);
    const run = await settledRun(t, id);
    t.assert.equal(run.status, "completed", run.errorMessage);
    t.assert.equal(run.turnMessageId, null);
    await openHandlers(page, false, /Large order alert/);
    await page.getByText(/Completed$/).waitFor();
    await page.getByText("**Large order** A-1042").waitFor();
    await capture(page, "04-last-run", "The creator sees the last result beside the script.");

    const chat = await t.page(owner);
    await chat.goto("/chat");
    await chat.getByText("Event handler “Large order alert”").waitFor();
    await chat.locator('[data-streamdown="strong"]', { hasText: "Large order" }).waitFor();
    await capture(chat, "05-web-chat", "The printed text arrives in the creator's web chat under the handler's name.");

    t.assert.equal((await send({ id: "A-1043", total: 20 })).status, 202);
    t.assert.equal((await settledRun(t, id, 2)).status, "skipped");
    await openHandlers(page, false, /Large order alert/);
    await page.getByText(/Nothing to send$/).waitFor();

    t.assert.equal((await send({ id: "A-1044" })).status, 202);
    const failed = await settledRun(t, id, 3);
    t.assert.equal(failed.status, "failed");
    t.assert.match(failed.errorMessage, /KeyError: 'total'$/);
    await openHandlers(page, false, /Large order alert/);
    await page.getByText(/KeyError: 'total'/).waitFor();
    await capture(page, "06-error", "A failed script shows the end of its Python error.");
    await chat.reload();
    await chat.getByText("Event handler “Large order alert”").waitFor();
    t.assert.equal(await chat.getByText("Event handler “Large order alert”").count(), 1);
    // Opening an empty web chat asks the model for a greeting. These events left a message in it first.
    t.assert.equal(await modelCalls(), before);
  });
  t.assert.equal((await t.query("SELECT count(*)::int AS n FROM message WHERE \"organizationId\" = $1", [team.id]))[0].n, 0);

  await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["zh", owner.userId]);
  const mobile = await t.page(owner, { locale: "zh", viewport: { width: 375, height: 812 } });
  await openHandlers(mobile, true, /Large order alert.*脚本/);
  const fits = () => mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  await mobile.getByLabel("Python 脚本").waitFor();
  t.assert.ok(await fits());
  await capture(mobile, "07-mobile-zh", "The script scrolls inside its own box on a 375 px screen in Chinese.");
  await mobile.getByRole("button", { name: "新建处理器" }).click();
  const mobileForm = mobile.getByRole("dialog");
  await mobileForm.getByLabel("标题").fill("大额订单提醒");
  await mobileForm.getByRole("tab", { name: "脚本" }).click();
  await mobileForm.getByLabel("脚本的作用").fill("订单金额达到 100 元时提醒我");
  await mobileForm.getByLabel("Python 脚本").fill(script);
  await mobileForm.getByLabel("Python 脚本").evaluate(element => element.scrollTo(0, 0));
  t.assert.ok(await fits());
  await capture(mobile, "08-mobile-zh-create", "The create form on a 375 px screen in Chinese.");

  await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["en", owner.userId]);
  for (const action of ["Pause", "Resume"]) {
    await page.getByRole("button", { name: action, exact: true }).click();
    await page.getByText("Event handler " + action.toLowerCase() + "d", { exact: true }).waitFor();
    if (action === "Pause") await capture(page, "09-paused", "A paused script handler keeps its script and history.");
    // The notice covers the next button, and it stays while the pointer is over it.
    await page.mouse.move(0, 0);
  }
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByText("Event handler deleted", { exact: true }).waitFor();
  t.assert.deepEqual((await t.api(owner, path)).items.map(item => item.handlerType), ["agent"]);
}, { timeout: 240_000 });

test("Slack DM delivery and a script preview before saving", async t => {
  const capture = (page, name, caption) => shot(t, page, name, caption, "/tmp/openwaka-event-preview-screenshots");
  const owner = await t.user("Robin");
  const team = await t.team(owner, "Sales");
  const path = "/api/orgs/" + team.id + "/event-triggers";
  const page = await t.page(owner);
  await openHandlers(page, false, null);
  const form = page.getByRole("dialog");
  const newHandler = () => page.getByRole("button", { name: "New handler" }).click();
  const delivery = form.getByRole("combobox", { name: "Send results to" });
  await newHandler();
  await delivery.click();
  t.assert.equal(await page.getByRole("option", { name: "Slack DM" }).count(), 0);
  await page.keyboard.press("Escape");
  t.assert.equal(await form.getByRole("link", { name: "Connect Slack first" }).getAttribute("href"), "/channels");
  await capture(page, "01-slack-not-connected", "Slack DM stays off until the team connects Slack.");

  await t.query(`INSERT INTO slack_connection (id, "organizationId", "slackTeamId", "slackTeamName", "appId", "botUserId", "botTokenSealed", "updatedAt")
    VALUES ($1, $2, $3, 'Sales', 'AAPP', 'UBOT', 'sealed', now())`, [randomUUID(), team.id, "T" + randomUUID()]);
  // Opening the dialog while the list is loading must preserve the draft when Slack becomes available.
  const list = Promise.withResolvers();
  await page.route("**" + path, async route => {
    await list.promise;
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    // This preview test has a placeholder token. The channel spec exercises real identity checks against fake Slack.
    await route.fulfill({ response, json: { ...await response.json(), slackConnected: true } });
  });
  await openHandlers(page, false, null);
  await newHandler();
  await form.getByLabel("Title").fill("Large order alert");
  list.resolve();
  await form.getByRole("link", { name: "Connect Slack first" }).waitFor({ state: "detached" });
  t.assert.equal(await form.getByLabel("Title").inputValue(), "Large order alert");
  await form.getByRole("tab", { name: "Script" }).click();
  await form.getByLabel("What does the script do?").fill("Tell me about orders of $100 or more.");
  await form.getByRole("button", { name: "Test script" }).click();
  const run = form.getByRole("button", { name: "Run preview" });
  t.assert.ok(await run.isDisabled());
  const source = form.getByLabel("Python script");
  await source.fill('import json, sys\nevent = json.load(sys.stdin)\nif event["total"] >= 100\n    print("Large order", event["id"])');
  await run.click();
  await form.getByText(/SyntaxError: expected ':'/).waitFor({ timeout: 45_000 });
  // With the test open, the form is taller than the screen and scrolls inside the dialog.
  const box = await form.boundingBox();
  t.assert.ok(box.y >= 0 && box.y + box.height <= 720, JSON.stringify(box));
  await capture(page, "02-preview-syntax-error", "A preview shows the exact Python error before anything is saved.");
  await source.fill('import json, sys\nevent = json.load(sys.stdin)\nif event["total"] >= 100:\n    print("Large order", event["id"])');
  await run.click();
  await form.getByLabel("Preview output").filter({ hasText: "Large order A-1042" }).waitFor({ timeout: 45_000 });
  await capture(page, "03-preview-output", "A working script shows the message it would send.");
  const sample = form.getByLabel("Sample event (JSON)");
  await sample.fill("{");
  t.assert.equal(await form.getByLabel("Preview output").count(), 0);
  await run.click();
  await form.getByText("Enter a valid JSON sample.").waitFor();
  await sample.fill('{"id": "A-1043", "total": 20}');
  await run.click();
  await form.getByText("No output (would skip)", { exact: true }).waitFor({ timeout: 45_000 });
  await capture(page, "04-preview-no-output", "A script that prints nothing would skip the event.");
  t.assert.deepEqual((await t.api(owner, path)).items, []);
  t.assert.equal((await t.query('SELECT count(*)::int AS n FROM event_handler_run WHERE "organizationId" = $1', [team.id]))[0].n, 0);

  await delivery.click();
  await page.getByRole("option", { name: "Slack DM" }).click();
  await capture(page, "05-slack-delivery", "Results can go to the creator's own Slack DM.");
  await form.getByRole("button", { name: "Create handler" }).click();
  await page.getByText("Event handler created", { exact: true }).waitFor();
  const row = title => page.getByRole("button", { name: title });
  await row(/Large order alert.*Webhook.*Script.*Slack DM/).waitFor();
  t.assert.equal((await t.api(owner, path)).items[0].deliveryChannel, "slack_dm");
}, { timeout: 180_000 });

test("app trigger approved in chat receives a signed event and shows its source on desktop and mobile", async t => {
  const owner = await t.user("Robin");
  const team = await t.team(owner, "Support");
  const service = `/api/orgs/${team.id}/connectors/linear`;
  async function connect(body) {
    const started = await t.api(owner, service + "/oauth", { method: "POST", body });
    const result = await fetch(t.connector.origin + "/oauth/" + started.connectionRequestId, { redirect: "manual" });
    t.assert.equal(result.status, 302);
    const { accounts } = await t.api(owner, service + "/accounts");
    t.assert.equal(accounts.find(account => account.id === started.connectionId)?.status, "active");
    return started.connectionId;
  }
  const connectionId = await connect({ scope: "team" });
  await t.api(owner, service + "/accounts/" + connectionId, { method: "PATCH", body: { label: "Customer care" } });
  await withWebhooks(t, async ({ origin, post }) => {
    const chat = await t.page(owner);
    await chat.goto(origin + "/chat");
    await chat.locator(".is-assistant").first().waitFor({ timeout: 60_000 });
    const box = chat.getByRole("textbox", { name: "Message Waka" });
    await box.fill("#e2e app-trigger " + connectionId);
    await box.press("Enter");
    const approve = chat.locator('[data-slot="chat-approval-choices"] button[data-option-tone="primary"]').first();
    await approve.waitFor({ timeout: 60_000 });
    await chat.getByText(/Linear · Customer care/).first().waitFor();
    await chat.getByText(/Visible to · Entire team/).first().waitFor();
    await chat.getByText(/Settings · Default settings/).first().waitFor();
    t.assert.equal(t.connector.subscriptions.size, 0);
    await shot(t, chat, "app-approval", "Review the account, event and instruction before subscribing.");
    await approve.click();
    const row = await waitFor(async () => (await t.query(`SELECT h.id, s."appSubscriptionId" FROM event_handler h
      JOIN event_source s ON h."sourceId" = s.id WHERE s."connectionId" = $1`, [connectionId]))[0], { message: "app subscription" });
    const remote = t.connector.subscriptions.get(row.appSubscriptionId);
    t.assert.equal(remote.status, "active");
    const body = { id: randomUUID(), type: "trigger.message", version: 1, createdAt: Date.now(), data: {
      subscriptionId: remote.id, triggerId: remote.triggerId, externalUserId: remote.userId, connectedAccountId: remote.connectedAccountId,
      service: "linear", payload: { title: "PONG-SUPPORT" },
    } };
    const time = Math.floor(Date.now() / 1000);
    const mac = createHmac("sha256", t.connector.env.OOMOL_WEBHOOK_SECRET).update(time + "." + JSON.stringify(body)).digest("hex");
    const headers = { "x-oo-signature": "t=" + time + ",v1=" + mac };
    const url = new URL("/eve/v1/app-events", origin);
    t.assert.equal((await post(url, body, headers)).status, 202);
    t.assert.equal((await post(url, body, headers)).status, 204);
    const run = await settledRun(t, row.id);
    t.assert.equal(run.status, "completed", run.errorMessage);
    await chat.reload();
    await chat.locator(".is-assistant").filter({ hasText: "PONG-SUPPORT" }).first().waitFor();
    await shot(t, chat, "app-result", "The signed update arrives once in the creator’s web chat.");
  });
  for (const mobile of [false, true]) {
    const page = await t.page(owner, mobile ? { viewport: { width: 375, height: 812 } } : {});
    await openHandlers(page, false, /Support requests/);
    await page.getByText("Linear · Customer care", { exact: true }).waitFor();
    const received = page.getByText(/Last event · \d/);
    await received.waitFor();
    t.assert.ok(await received.evaluate(el => el.getBoundingClientRect().top - el.parentElement.previousElementSibling.getBoundingClientRect().bottom >= 10));
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot(t, page, mobile ? "app-mobile" : "app-desktop", "App account and last event on " + (mobile ? "a 375 px screen." : "desktop."));
  }
  const [original] = t.connector.subscriptions.values();
  await t.query("UPDATE connection SET status='expired' WHERE id=$1", [connectionId]);
  t.assert.equal(await connect({ connectionId }), connectionId);
  t.assert.equal(t.connector.subscriptions.size, 0);
  const page = await t.page(owner);
  await openHandlers(page, false, /Support requests.*Paused/);
  await page.getByText(/The account was reconnected/).waitFor();
  await shot(t, page, "app-reconnected", "After signing in again, check the account before resuming.");
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await page.getByRole("button", { name: /Support requests.*Active/ }).waitFor();
  await page.getByText(/The account was reconnected/).waitFor({ state: "hidden" });
  const [replacement] = t.connector.subscriptions.values();
  t.assert.notEqual(replacement.connectedAccountId, original.connectedAccountId);
  t.assert.equal(replacement.triggerId, original.triggerId);
  t.assert.deepEqual(replacement.config, original.config);
}, { timeout: 240_000 });

test("page watch shows the public link, cadence, last check and read error", async t => {
  const owner = await t.user("Reese");
  const team = await t.team(owner, "Sales");
  const source = randomUUID(), handler = randomUUID();
  const url = "https://example.test/pricing";
  await t.query(`INSERT INTO event_source(id,"organizationId","createdByUserId",name,kind,"appTriggerId","appTriggerConfig","lastError","updatedAt")
    VALUES ($1,$2,$3,'Standard plans','app','web.page_changed',$4,'Page not found (HTTP 404).',now())`,
    [source, team.id, owner.userId, JSON.stringify({ url, everyMinutes: 1440 })]);
  await t.query(`INSERT INTO event_handler(id,"organizationId","sourceId","createdByUserId",title,instruction,"updatedAt")
    VALUES ($1,$2,$3,$4,'Pricing alerts','Tell me when a price changes.',now())`, [handler, team.id, source, owner.userId]);
  await t.query(`INSERT INTO chat_state_cache(key_prefix,cache_key,value) VALUES ('web.page_changed',$1,'{}')`, [source]);
  const listing = await t.api(owner, "/api/orgs/" + team.id + "/event-triggers");
  t.assert.equal(listing.items[0].source.missingSubscription, false);
  const page = await t.page(owner);
  page.setDefaultTimeout(60_000);
  await openHandlers(page, false, /Pricing alerts/);
  await page.getByText("Check interval · 1 day").waitFor();
  await page.getByText(/Last check · .*\d/).waitFor();
  await page.getByText(/HTTP 404/).waitFor();
  t.assert.equal(await page.getByRole("link", { name: url }).getAttribute("href"), url);
  const row = page.getByRole("button", { name: /Pricing alerts/ });
  const [header, address] = await Promise.all([row.boundingBox(), page.getByRole("link", { name: url }).boundingBox()]);
  t.assert.ok(address.y - header.y - header.height >= 6, "the address must not touch the header, which is shaded on hover");
  await row.hover();
  await shot(t, page, "page-watch", "The watch keeps checking after a missing page. The address, frequency and last check stay visible.");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.getByText("Event handler paused", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Resume", exact: true }).waitFor();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await page.getByText("Event handler deleted", { exact: true }).waitFor();
  await page.getByRole("link", { name: url }).waitFor({ state: "detached" });
  t.assert.equal((await t.query("SELECT 1 FROM chat_state_cache WHERE cache_key=$1", [source])).length, 0);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 180_000 });
