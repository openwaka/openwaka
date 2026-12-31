import { visitorPage } from "../analytics-page.mjs";
import { zipFiles } from "../fake-github.mjs";
import { test } from "../harness.mjs";

const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const skill = name => "---\nname: " + name + "\ndescription: Compare supplier prices.\n---\n# Compare quotes\nUse the attached table.";
const price = { "SKILL.md": skill("price-check"), "scripts/prices.py": "print('sample')" };

test("standalone skills: inspect once, confirm a team skill and keep the selected GitHub revision", async t => {
  const admin = await t.user("Store Admin"), team = await t.team(admin, "Coffee Shop");
  const web = await t.stack.startWeb("standalone", { WAKA_FLAG_PLUGIN_PREVIEW: team.id });
  try {
    const page = await visitorPage(t, admin);
    const dialog = page.getByRole("dialog");
    const open = async () => {
      await page.goto(web.url + "/connector");
      await button(page, "Add plugin").click({ timeout: 60_000 });
      await page.getByRole("menuitem", { name: "Install from GitHub or ZIP" }).click();
    };
    const upload = files => dialog.locator('input[type="file"]').setInputFiles({
      name: "suppliers.zip", mimeType: "application/zip", buffer: zipFiles(Object.entries(files).map(([path, data]) => ({ path, data }))),
    });
    const paths = async () => (await t.storedFiles(team.id)).map(file => file.path).filter(p => p.startsWith("skills/")).sort();
    await open();
    await upload({ "one/SKILL.md": skill("one"), "two/SKILL.md": skill("two") });
    await dialog.getByRole("alert").getByText(/upload one skill at a time/).waitFor();
    t.assert.equal(await button(dialog, "Add to Skills").count(), 0);
    await button(dialog, "Back").click();
    await upload(price);
    await button(dialog, "Add to Skills").waitFor();
    await dialog.getByText("price-check", { exact: true }).waitFor();
    await dialog.getByText(/2 files/).waitFor();
    await dialog.getByText("scripts/prices.py", { exact: true }).waitFor();
    await t.screenshot(page, "review-standalone", { caption: "The uploaded ZIP contains a team skill. Review its files and script before deciding." });
    await button(dialog, "Back").click();
    await dialog.getByRole("textbox").waitFor();
    t.assert.deepEqual(await paths(), []);
    await upload(price);
    await button(dialog, "Add to Skills").click();
    await page.waitForURL("**/skills/price-check", { timeout: 60_000 });
    const installed = ["skills/price-check/SKILL.md", "skills/price-check/scripts/prices.py"];
    t.assert.deepEqual(await paths(), installed);

    await page.setViewportSize({ width: 390, height: 844 });
    await open();
    await upload({ "SKILL.md": skill("price-check") });
    await dialog.getByRole("alert").getByText(/cannot undo/).waitFor();
    await button(dialog, "Confirm replacement").waitFor();
    t.assert.equal(await button(dialog, "Add to Skills").count(), 0);
    await t.screenshot(page, "replace-standalone", { fullPage: false, caption: "On a phone, a name match requires a separate replacement decision. Going back preserves every original file." });
    await button(dialog, "Back").click();
    t.assert.deepEqual(await paths(), installed);
    const repo = "shop/comparisons", commit = "ab".repeat(20);
    t.github.revision(repo, "HEAD", commit, { "prices/SKILL.md": skill("listed-prices"), "quotes/SKILL.md": skill("quotes") });
    await dialog.getByRole("textbox").fill("https://github.com/" + repo);
    await button(dialog, "Preview").click();
    await button(dialog, "prices").waitFor();
    t.github.revision(repo, "HEAD", "ce".repeat(20), { "quotes/SKILL.md": skill("other") });
    await button(dialog, "quotes").click();
    await dialog.getByText("Git commit " + commit).waitFor();
    t.assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await t.screenshot(page, "pinned-standalone", { fullPage: false, caption: "A repository can offer several skills. Only the selected directory at the reviewed revision will be added." });
    await button(dialog, "Add to Skills").click();
    await page.waitForURL("**/skills/quotes", { timeout: 60_000 });
    t.assert.deepEqual(await paths(), [...installed, "skills/quotes/SKILL.md"]);
    const response = await fetch(web.url + "/api/orgs/" + team.id + "/plugins", { headers: { cookie: admin.cookie } });
    t.assert.deepEqual((await response.json()).plugins, []);
    const events = () => t.posthog.events.filter(e => e.event === "waka_skill_import_finished" && e.properties.org_id === team.id
      && e.properties.entry_point === "plugin_preview");
    await t.waitFor(() => events().filter(e => e.properties.stage === "import").length === 2, { message: "two standalone imports" });
    t.assert.ok(events().some(e => e.properties.reason === "invalid" && e.properties.stage === "preview"));
    t.assert.ok(events().filter(e => e.properties.stage === "import").every(e => e.properties.action === "create"));
    t.assert.doesNotMatch(JSON.stringify(events()), /price-check|suppliers|comparisons|quotes|prices\.py|SKILL\.md/);
    t.assert.deepEqual(page.errors, []);
  } finally { await web.stop(); }
}, { timeout: 240_000 });
