import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, waitFor } from "../harness.mjs";

const directory = "/tmp/openwaka-event-triggers-screenshots";

async function shot(t, page, name, caption) {
  await mkdir(directory, { recursive: true });
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const file = await t.screenshot(page, name, { caption });
  await copyFile(file, directory + "/" + name + ".png");
}

async function openHandlers(page, chinese = false) {
  await page.goto("/reminders");
  if (!chinese) await page.getByRole("tab", { name: "Calendar" }).click();
  await page.getByRole("combobox", { name: chinese ? "范围" : "Scope", exact: true }).click();
  await page.getByRole("option", { name: chinese ? "事件处理器" : "Event handlers" }).click();
  await page.getByRole("tab", { name: chinese ? "列表" : "List", selected: true }).waitFor();
  await page.getByRole("button", { name: /Flag delayed orders/ }).click();
}

async function fireWebhook(t, url, handlerId) {
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
  const model = fileURLToPath(new URL("../count-model-calls.mjs", import.meta.url));
  const web = await t.stack.startWeb("web-events", {
    ...env, NODE_OPTIONS: env.NODE_OPTIONS + " --import=" + model,
    WAKA_E2E_FAKE_MODEL: "1", WAKA_E2E_MODEL_LOG: join(env.WAKA_LOCAL_BLOB_DIR, "..", "event-model.log"),
    WAKA_MODEL: "local/events", WAKA_MODEL_CONTEXT_TOKENS: "200000", AI_GATEWAY_API_KEY: "local-only",
  }, { cleanEnv: true });
  try {
    const post = search => fetch(web.url + url.pathname + search, { method: "POST", body: JSON.stringify({ order: "PONG-ORDER" }) });
    t.assert.equal((await post("")).status, 401);
    t.assert.equal((await post(url.search)).status, 202);
    const run = await waitFor(async () => (await t.query(
      'SELECT status, "turnMessageId" FROM event_handler_run WHERE "handlerId" = $1 AND status IN (\'completed\', \'failed\')',
      [handlerId],
    ))[0], { message: "event run settlement", timeout: 60_000 });
    t.assert.equal(run.status, "completed");
    t.assert.ok(run.turnMessageId);
  } finally {
    await web.stop();
  }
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
  await fireWebhook(t, url, other.handlerId);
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
