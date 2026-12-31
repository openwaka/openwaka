import { once } from "node:events";
import { copyFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { visitorPage } from "../analytics-page.mjs";
import { startFakeSlack } from "../fake-slack.mjs";
import { test, waitFor } from "../harness.mjs";

const screenshots = "/tmp/openwaka-slack-onboarding-web-chat-screenshots";
async function shot(t, page, name, caption) {
  await mkdir(screenshots, { recursive: true });
  const file = await t.screenshot(page, name, { caption, fullPage: false });
  await copyFile(file, `${screenshots}/${name}.png`);
}

test("Slack setup and settings share the public channel picker, with explicit external opt-in and reconnect", async t => {
  const admin = await t.user("Alex");
  await t.team(admin, "Northwind");
  const rooms = ["announcements", "design", "launch", "partners", "sales"].map((name, index) => ({
    id: "CJOIN" + index, name, is_channel: true, is_private: false, is_archived: false, is_member: !index,
    topic: { value: index === 2 ? "Product releases" : "" }, num_members: [127, 8, 32, 14, 26][index],
    is_shared: index === 3, is_ext_shared: index === 3,
  }));
  const joins = [];
  const greetings = [];
  let legacy = false;
  const fake = await startFakeSlack({ workspaceName: "Northwind", teamId: "TPICKER", installerId: "UADMIN", handleRequest: async (req, res) => {
    const json = body => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.url.endsWith("/conversations.list")) return json({ ok: true, channels: rooms });
    if (req.url.endsWith("/conversations.join") || req.url.endsWith("/chat.postMessage")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      const fields = new URLSearchParams(body);
      const id = fields.get("channel");
      if (req.url.endsWith("/chat.postMessage")) {
        greetings.push({ id, text: fields.get("text") });
        return json({ ok: true });
      }
      joins.push(id);
      if (legacy) return json({ ok: false, error: "missing_scope" });
      const room = rooms.find(room => room.id === id);
      if (!room) return json({ ok: false, error: "channel_not_found" });
      room.is_member = true;
      return json({ ok: true, channel: room });
    }
    return json({ ok: false, error: "unknown_method" });
  } });
  let web;
  try {
    web = await t.stack.startWeb("slack-configured", fake.env);
    const page = await t.page(admin);
    await page.goto(web.url + "/channels");
    await page.getByRole("link", { name: "Add to Slack", exact: true }).click({ timeout: 60_000 });
    t.assert.ok(new URL(page.url()).searchParams.get("scope").split(",").includes("channels:join"));
    await page.getByRole("link", { name: "Allow" }).click();
    const dialog = page.getByRole("dialog");
    const box = name => dialog.getByRole("checkbox", { name, exact: true });
    await box("#announcements").waitFor({ timeout: 60_000 });
    await waitFor(() => greetings.length, { message: "installer welcome after OAuth" });
    t.assert.equal(greetings[0].id, "UADMIN");
    t.assert.match(greetings[0].text, /Northwind/);
    t.assert.ok(await box("#announcements").isDisabled());
    await dialog.getByText("Joined", { exact: true }).waitFor();
    await dialog.getByText("External", { exact: true }).waitFor();
    await dialog.getByText("Select all public").click();
    t.assert.ok(!await box("#partners").isChecked());
    t.assert.equal(await dialog.locator("input:checked").count(), 4);
    await dialog.getByText("Clear", { exact: true }).click();
    const search = dialog.getByRole("searchbox");
    await search.fill("releases");
    t.assert.equal(await dialog.getByRole("checkbox").count(), 1);
    await box("#launch").check();
    await search.fill("");
    await box("#design").check();
    await shot(t, page, "slack-picker", "Choose internal public channels after Slack approval. Shared channels need an explicit selection.");
    await dialog.getByRole("button", { name: "Add Setall to 2 channels" }).click();
    await dialog.waitFor({ state: "hidden" });
    t.assert.deepEqual(joins.sort(), ["CJOIN1", "CJOIN2"]);
    await page.getByRole("region", { name: "Slack", exact: true }).getByRole("link", { name: "Manage", exact: true }).click();
    await page.getByRole("button", { name: "Add to channels" }).click();
    await box("#launch").waitFor();
    t.assert.ok(await box("#launch").isDisabled());
    legacy = true;
    await box("#sales").check();
    await dialog.getByRole("button", { name: "Add Setall to 1 channel" }).click();
    await dialog.getByRole("link", { name: /Reconnect Slack/ }).waitFor();
    await dialog.getByText("/invite @Setall", { exact: true }).waitFor();
    await page.locator("[data-sonner-toast]").first().waitFor({ state: "hidden" });
    await shot(t, page, "slack-reconnect", "Reconnect older installations or copy the Slack invite command.");
    await dialog.getByRole("link", { name: /Reconnect Slack/ }).click();
    await page.getByRole("link", { name: "Allow" }).click();
    await box("#sales").waitFor();
    t.assert.equal(greetings.length, 1);
    await t.api(admin, "/api/auth/update-user", { method: "POST", body: { locale: "zh" } });
    const mobile = await t.page(admin, { locale: "zh", viewport: { width: 375, height: 812 } });
    await mobile.goto(web.url + "/channels/slack");
    await mobile.getByRole("button", { name: "加入频道", exact: true }).click();
    await mobile.getByRole("checkbox", { name: "#sales" }).check();
    const panel = mobile.getByRole("dialog");
    t.assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= 375));
    await shot(t, mobile, "slack-zh-375", "At 375 pixels the same picker shows existing memberships and the selected count in Chinese.");
    t.assert.deepEqual([...page.errors, ...mobile.errors], []);
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 240_000 });

test("Web composer steers a live Eve turn, drains the queue once, preserves Stop and restores long pastes", async t => {
  const owner = await t.user("Jamie");
  const team = await t.team(owner, "Northwind Studio");
  const prompts = [];
  const release = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  const first = "Summarize the launch plan";
  const detail = "Focus on the European launch";
  const queued = "Draft a customer update";
  const cancel = "Prepare the next report";
  const answer = "The European launch starts on Monday.";
  const done = "The customer update is ready.";
  const gateway = createServer(async (req, res) => {
    if (req.url === "/v1/models/catalog") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: "anthropic/claude-sonnet-5.5", providers: [
          { provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200000 },
        ] }], providerAliases: {},
      }));
      return;
    }
    if (!req.url.endsWith("/language-model")) return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString());
    const latest = JSON.stringify(prompt.findLast(message => message.role === "user"));
    prompts.push({ latest, prompt });
    const sse = data => res.write(`data: ${JSON.stringify(data)}\n\n`);
    res.writeHead(200, { "content-type": "text/event-stream" });
    sse({ type: "text-start", id: "reply" });
    if (latest.includes(first) || latest.includes(detail)) await release.promise;
    if (latest.includes(cancel)) await stopped.promise;
    const delta = latest.includes(queued) ? done : latest.includes(detail) ? answer : "How can I help today?";
    sse({ type: "text-delta", id: "reply", delta });
    sse({ type: "text-end", id: "reply" });
    sse({ type: "finish", finishReason: { unified: "stop" },
      usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } });
    res.end();
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
    web = await t.stack.startWeb("web-chat", {
      ...env, WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`,
      WAKA_MODEL: "anthropic/claude-sonnet-5.5", AI_GATEWAY_API_KEY: "test-gateway-key",
    }, { cleanEnv: true });
    const page = await visitorPage(t, owner);
    await page.goto(web.url + "/chat");
    const input = page.getByRole("textbox", { name: "Message Setall" });
    const replies = page.locator(".is-assistant");
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    const tray = page.getByRole("region", { name: "Messages to send after this reply" });
    const send = async (text, key = "Enter") => { await input.fill(text); await input.press(key); };
    await replies.filter({ hasText: "How can I help today?" }).waitFor({ timeout: 60_000 });
    await stop.waitFor({ state: "hidden" });
    await send(first);
    await waitFor(() => prompts.some(p => p.latest.includes(first)), { message: "active Eve generation" });
    await input.fill("Check delivery dates");
    await page.getByRole("button", { name: "Choose when to send" }).click();
    await page.getByRole("menuitemradio", { name: /^Send after this reply/ }).click();
    await tray.getByRole("button", { name: "Edit" }).click();
    t.assert.equal(await input.inputValue(), "Check delivery dates");
    await send(queued);
    await send("Remove this note");
    await tray.getByRole("button", { name: "Remove" }).last().click();
    await send(detail, "Control+Shift+Enter");
    await page.locator(".is-user").filter({ hasText: detail }).waitFor();
    const merged = await waitFor(() => prompts.find(p => p.latest.includes(detail)), { message: "steer delivered before release" });
    t.assert.ok(JSON.stringify(merged.prompt).includes(first));
    t.assert.ok(!prompts.some(p => p.latest.includes(queued)));
    t.assert.equal(await page.evaluate(() => localStorage.getItem("waka:web-send-mode")), "queue");
    await shot(t, page, "chat-queue", "A message can join the running reply. One that goes out after it stays editable above the composer.");
    release.resolve();
    await replies.filter({ hasText: done }).waitFor({ timeout: 60_000 });
    await stop.waitFor({ state: "hidden" });
    t.assert.equal(await replies.filter({ hasText: answer }).count(), 1);
    t.assert.equal(await page.locator(".is-user").filter({ hasText: detail }).count(), 1);
    t.assert.equal(prompts.filter(p => p.latest.includes(queued)).length, 1);
    await page.reload();
    await replies.filter({ hasText: done }).waitFor();
    t.assert.equal(await replies.filter({ hasText: answer }).count(), 1);
    await send(cancel);
    await waitFor(() => prompts.some(p => p.latest.includes(cancel)));
    await input.fill("Keep these notes");
    await page.getByRole("button", { name: "Send · Send after this reply", exact: true }).waitFor();
    await input.press("Enter");
    await stop.click();
    await tray.getByText("Not sent yet").waitFor();
    stopped.resolve();
    await stop.waitFor({ state: "hidden" });
    await tray.getByText("Keep these notes").waitFor();
    t.assert.ok(!prompts.some(p => p.latest.includes("Keep these notes")));
    await shot(t, page, "chat-paused", "Stop keeps the queued draft available for manual sending, editing or removal.");
    await tray.getByRole("button", { name: "Send now" }).click();
    await waitFor(() => prompts.some(p => p.latest.includes("Keep these notes")));
    await stop.waitFor({ state: "hidden" });
    await tray.waitFor({ state: "hidden" });
    t.assert.equal(prompts.filter(p => p.latest.includes("Keep these notes")).length, 1);
    const text = "Notes from the launch meeting.\n".repeat(30);
    await input.evaluate((el, text) => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: data });
      el.dispatchEvent(event);
    }, text);
    await page.locator('li[data-status="ready"]').getByText("pasted-text.txt").waitFor();
    await shot(t, page, "chat-paste", "Long pasted notes become a text attachment with an inline undo action.");
    await page.getByRole("button", { name: "Keep inline" }).click();
    t.assert.equal(await input.inputValue(), text);
    await input.fill("");
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(["Quarterly figures"], "figures.txt", { type: "text/plain" }));
      return data;
    });
    await replies.last().dispatchEvent("dragenter", { dataTransfer: transfer });
    await input.dispatchEvent("dragenter", { dataTransfer: transfer });
    await replies.last().dispatchEvent("dragleave", { dataTransfer: transfer });
    await input.dispatchEvent("dragover", { dataTransfer: transfer });
    await page.getByText("Drop files to attach").waitFor();
    await shot(t, page, "chat-drop", "Dragging over messages and the composer keeps a single drop target visible.");
    await input.dispatchEvent("drop", { dataTransfer: transfer });
    await page.locator('li[data-status="ready"]').getByText("figures.txt").waitFor();
    await page.getByText("Drop files to attach").waitFor({ state: "hidden" });
    const actions = () => t.posthog.events.filter(e => e.event === "waka_composer_action" && e.properties.org_id === team.id);
    await waitFor(() => actions().some(e => e.properties.action === "flush"), { message: "local composer analytics" });
    t.assert.ok(!JSON.stringify(actions()).includes(queued));
    t.assert.deepEqual(page.errors, []);
  } finally {
    release.resolve();
    stopped.resolve();
    await web?.stop();
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
  }
}, { timeout: 300_000 });
