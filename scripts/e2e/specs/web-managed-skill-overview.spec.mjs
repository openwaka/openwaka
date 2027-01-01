import { startGateway } from "../fake-gateway.mjs";
import { test } from "../harness.mjs";

const name = "ad-library-spy";
const path = "/skills/" + name + "?source=managed";
const chatLinks = 'main a[href*="/chat?prompt="]';

async function menu(page, action) {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

test("built-in skill: a member opens an example without sending it and reads the package", async t => {
  const admin = await t.user("Dana"), team = await t.team(admin, "North shop"), member = await t.member(admin, team, "Ada");
  const gateway = await startGateway({});
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
    web = await t.stack.startWeb("built-in", { ...env, ...gateway.env, WAKA_FLAG_PLUGIN_PREVIEW: team.id }, { cleanEnv: true });
    const page = await t.page(member);
    const first = await page.context().newPage();
    await first.goto(web.url + "/chat");
    const draft = first.locator("textarea").first();
    await draft.fill("Save my first request", { timeout: 60_000 });
    await page.goto(web.url + path);
    await page.getByRole("heading", { name: "Competitor Ad Library Teardown", level: 1 }).waitFor({ timeout: 60_000 });
    await page.getByRole("heading", { name: "Example requests" }).waitFor();
    t.assert.equal(await page.getByRole("tree").count(), 0);
    t.assert.equal(await page.locator("main article ol li").count(), 4);
    t.assert.equal(await page.locator(chatLinks).count(), 4);
    const examples = page.getByRole("link", { name: "Try", exact: true });
    const primary = page.getByRole("link", { name: "Try in chat" });
    t.assert.equal(await primary.getAttribute("href"), await examples.first().getAttribute("href"));
    const example = examples.nth(1);
    const text = await example.locator("..").locator("span").first().innerText();
    const command = "/" + name + " " + text;
    await t.screenshot(page, "overview", { caption: "A member sees the outcome, example requests, four steps and the available files." });
    const [chat] = await Promise.all([page.context().waitForEvent("page"), example.click()]);
    const composer = chat.locator("textarea").first();
    await t.waitFor(async () => (await composer.inputValue()).trim() === command, { timeout: 60_000, message: "the selected example in a new chat" });
    await chat.getByRole("button", { name: "Send", exact: true }).waitFor();
    t.assert.equal(await draft.inputValue(), "Save my first request");
    t.assert.equal(await chat.locator(".is-user").count(), 0);
    t.assert.deepEqual(await t.query('SELECT id FROM message WHERE "organizationId" = $1 AND parts::text LIKE $2', [team.id, "%/" + name + "%"]), []);
    await t.screenshot(chat, "draft", { fullPage: false, caption: "The second example is ready to edit. Nothing was sent and the original tab kept its draft." });
    await chat.close();
    await first.close();
    await page.getByRole("button", { name: "More actions" }).click();
    t.assert.equal(await page.getByRole("menuitem", { name: /Copy as team skill|Turn off|Edit|Delete/ }).count(), 0);
    const [zip] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Download .zip" }).click()]);
    t.assert.equal(zip.suggestedFilename(), name + ".zip");
    t.assert.equal(await zip.failure(), null);
    await page.keyboard.press("Escape");
    await menu(page, "View source");
    await page.waitForURL(web.url + path + "&file=SKILL.md");
    const source = page.getByRole("region", { name: "SKILL.md" });
    await source.waitFor();
    t.assert.match(await source.innerText(), /name: ad-library-spy/);
    await t.screenshot(page, "source", { fullPage: false, caption: "View source opens the original file, including its header. It is read-only." });
    await page.goBack();
    await page.getByRole("link", { name: "scripts/ads.py", exact: true }).click();
    await page.waitForURL(web.url + path + "&file=scripts%2Fads.py");
    await page.getByRole("region", { name: "scripts/ads.py" }).waitFor();
    t.assert.deepEqual(page.errors, []);
    await page.close();

    const phone = await t.page(member, { viewport: { width: 390, height: 844 } });
    await phone.goto(web.url + path);
    await phone.getByRole("heading", { name: "How it works" }).waitFor();
    const meta = await phone.locator("main aside").boundingBox();
    const article = await phone.locator("main article").boundingBox();
    t.assert.ok(meta.y > article.y + article.height);
    t.assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(phone, "phone", { caption: "The phone layout puts the example requests and steps before the command and other details." });
    await phone.getByRole("link", { name: "Back to skills" }).click();
    await phone.waitForURL(web.url + "/skills");
    t.assert.deepEqual(phone.errors, []);
    await phone.close();
  } finally {
    await web?.stop();
    await gateway.stop();
  }
}, { timeout: 240_000 });

test("built-in skill: admins manage a separate copy and cannot launch an inactive original", async t => {
  const admin = await t.user("Dana"), team = await t.team(admin, "North shop");
  const web = await t.stack.startWeb("built-in-admin", { WAKA_FLAG_PLUGIN_PREVIEW: team.id });
  try {
    const page = await t.page(admin);
    await page.goto(web.url + path);
    await page.getByRole("link", { name: "Try in chat" }).waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "More actions" }).click();
    const off = page.getByRole("menuitem", { name: "Turn off" });
    await off.waitFor();
    await t.screenshot(page, "actions", { fullPage: false, caption: "Admins can turn off the original or create a separate team copy." });
    await off.click();
    await page.getByText("This skill is off. Setall won't use it.").waitFor();
    t.assert.equal(await page.locator(chatLinks).count(), 0);
    await t.screenshot(page, "off", { fullPage: false, caption: "The original stays readable while it is off. There are no links to start it." });
    await menu(page, "Turn on");
    await page.getByRole("link", { name: "Try in chat" }).waitFor();
    await menu(page, "Copy as team skill");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox").fill("weekly-review");
    await dialog.getByRole("button", { name: "Copy as team skill" }).click();
    await page.waitForURL(web.url + "/skills/weekly-review");
    await page.getByRole("heading", { name: "Weekly review", level: 1 }).waitFor();
    await page.getByRole("link", { name: "scripts/ads.py", exact: true }).waitFor();
    await t.screenshot(page, "copy", { fullPage: false, caption: "The team copy opens with its own name and the original package files." });

    const form = new FormData();
    const body = "---\nname: " + name + "\ndescription: Our own weekly checklist.\n---\n\n## Team instructions\n\nReview last week's inventory.";
    form.append("file", new File([body], name + "/SKILL.md"));
    const res = await fetch(t.base + "/api/orgs/" + team.id + "/skills/import", {
      method: "POST", headers: { origin: t.base, cookie: admin.cookie }, body: form,
    });
    t.assert.equal(res.status, 200, await res.clone().text());
    await page.goto(web.url + path);
    const teamLink = page.getByRole("link", { name: "Open team version" });
    await teamLink.waitFor();
    t.assert.equal(await page.locator(chatLinks).count(), 0);
    t.assert.equal(await page.locator("main aside code").count(), 0);
    await t.screenshot(page, "team-active", { fullPage: false, caption: "A team skill now has the same name. The original points to that skill instead of offering a trial." });
    await teamLink.click();
    await page.waitForURL(web.url + "/skills/" + name);
    await page.getByRole("heading", { name: "Team instructions" }).waitFor();
    t.assert.deepEqual(page.errors, []);
    await page.close();
  } finally {
    await web.stop();
  }
}, { timeout: 180_000 });

test("built-in skill: the file workspace is unchanged outside the preview", async t => {
  const admin = await t.user("Dana");
  await t.team(admin, "North shop");
  const page = await t.page(admin);
  await page.goto(path);
  await page.getByRole("button", { name: "Copy as team skill" }).waitFor({ timeout: 60_000 });
  await page.getByRole("tree").waitFor();
  await page.getByRole("article").first().waitFor();
  t.assert.equal(await page.getByRole("link", { name: "Try in chat" }).first().getAttribute("target"), null);
  await t.screenshot(page, "standard", { fullPage: false, caption: "Outside the preview, the original file navigation and toolbar remain available." });
  t.assert.deepEqual(page.errors, []);
  await page.close();
}, { timeout: 120_000 });
