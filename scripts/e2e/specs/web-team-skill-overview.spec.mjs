import { startGateway } from "../fake-gateway.mjs";
import { test } from "../harness.mjs";

const name = "weekly-stock";
async function setup(t, admin, team) {
  const form = new FormData();
  const source = "---\nname: weekly-stock\ndescription: Compare weekly sales across stores.\nmetadata:\n  waka-connectors: gmail\n---\n\n## Count deliveries\n\nRead this week's reports and flag low inventory.";
  form.append("file", new File([source], name + "/SKILL.md"));
  form.append("file", new File(["## Regions\n\nNorth shop and South shop."], name + "/regions.md"));
  const response = await fetch(t.base + "/api/orgs/" + team.id + "/skills/import", {
    method: "POST", headers: { origin: t.base, cookie: admin.cookie }, body: form,
  });
  t.assert.equal(response.status, 200, await response.clone().text());
}

async function menu(page, action) {
  await page.getByRole("button", { name: "More actions" }).click();
  const item = page.getByRole("menuitem", { name: action, exact: true });
  await item.click();
}

test("team skill: members see the instructions and can try the command without sending their draft", async t => {
  const admin = await t.user("Dana"), team = await t.team(admin, "North shop"), member = await t.member(admin, team, "Ada");
  const remove = t.connector.addServices([["gmail", "Gmail"]]);
  const gateway = await startGateway({});
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("team-overview", { ...stackEnv, ...gateway.env, WAKA_FLAG_PLUGIN_PREVIEW: team.id }, { cleanEnv: true });
    await setup(t, admin, team);
    const url = web.url + "/skills/" + name;
    const page = await t.page(member);
    const original = await page.context().newPage();
    await original.goto(web.url + "/chat");
    const draft = original.locator("textarea").first();
    await draft.fill("Keep my first draft", { timeout: 60_000 });
    await page.goto(url);
    await page.getByRole("heading", { level: 1, name: "Weekly stock" }).waitFor({ timeout: 60_000 });
    await page.getByRole("heading", { name: "Count deliveries" }).waitFor();
    await page.getByRole("list", { name: "Accounts for this skill" }).getByText("Gmail", { exact: true }).waitFor();
    const suggestion = page.getByText(/Only admins can edit team skills/);
    await suggestion.waitFor();
    t.assert.match(await suggestion.innerText(), /If your team accepts submissions.*team-only chat.*once an admin publishes it.*If submissions are off, contact an admin/);
    t.assert.equal(await page.getByText("Compare weekly sales across stores.", { exact: true }).count(), 1);
    t.assert.equal(await page.getByText("Reads", { exact: true }).count(), 0);
    t.assert.equal(await page.getByRole("tree").count(), 0);
    await t.screenshot(page, "member", { caption: "Ada sees the instructions, the required account and the team files together. Read counts are private to admins." });
    const trial = page.getByRole("link", { name: "Try in chat" });
    const [chat] = await Promise.all([page.context().waitForEvent("page"), trial.click()]);
    const composer = chat.locator("textarea").first();
    await t.waitFor(async () => (await composer.inputValue()).trim() === "/weekly-stock", { timeout: 60_000, message: "editable team command" });
    await chat.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 60_000 });
    t.assert.equal(await draft.inputValue(), "Keep my first draft");
    t.assert.equal(await chat.locator(".is-user").count(), 0);
    await t.screenshot(chat, "command", { fullPage: false, caption: "A separate tab holds an unsent command. The first tab still has the original draft." });
    await composer.fill("Change this request before sending");
    t.assert.equal(await draft.inputValue(), "Keep my first draft");
    t.assert.deepEqual(await t.query('SELECT id FROM message WHERE "organizationId" = $1 AND parts::text LIKE $2', [team.id, "%/weekly-stock%"]), []);
    await chat.close();
    await original.close();
    await page.getByRole("button", { name: "More actions" }).click();
    t.assert.equal(await page.getByRole("menuitem", { name: /Edit|Turn off|Delete skill/ }).count(), 0);
    await page.getByRole("menuitem", { name: "Copy path" }).waitFor();
    await t.screenshot(page, "read-only", { caption: "A member has the original file, the ZIP and a folder path, with no edit or delete actions." });
    const download = page.getByRole("menuitem", { name: "Download .zip" });
    const [zip] = await Promise.all([page.waitForEvent("download"), download.click()]);
    t.assert.equal(zip.suggestedFilename(), name + ".zip");
    t.assert.equal(await zip.failure(), null);
    await page.keyboard.press("Escape");
    await menu(page, "View source");
    const source = page.getByRole("dialog", { name: "Source files" });
    await source.getByText("Read-only", { exact: true }).waitFor();
    const mainFile = source.getByRole("textbox", { name: "SKILL.md" });
    t.assert.match(await mainFile.inputValue(), /waka-connectors: gmail/);
    t.assert.equal(await mainFile.isEditable(), false);
    t.assert.equal(await source.getByRole("button", { name: "Edit" }).count(), 0);
    t.assert.equal(page.url(), url);
    await t.screenshot(page, "original", { caption: "A member can see the full header and copy the original text without leaving the instructions." });
    await source.getByRole("combobox").selectOption("regions.md");
    const regions = source.getByRole("textbox", { name: "regions.md" });
    t.assert.match(await regions.inputValue(), /^## Regions/);
    t.assert.equal(await regions.isEditable(), false);
    await page.keyboard.press("Escape");
    await source.waitFor({ state: "hidden" });
    await page.getByRole("link", { name: "regions.md" }).click();
    await page.getByRole("heading", { name: "Regions" }).waitFor();
    t.assert.match(await page.locator("main").innerText(), /North shop and South shop/);
    t.assert.deepEqual(page.errors, []);
    await page.close();
    const phone = await t.page(member, { viewport: { width: 390, height: 844 } });
    await phone.goto(url);
    await phone.getByRole("heading", { name: "Count deliveries" }).waitFor();
    await phone.getByText("Gmail", { exact: true }).waitFor();
    const meta = await phone.locator("main aside").boundingBox();
    const article = await phone.locator("main article").first().boundingBox();
    t.assert.ok(meta.y > article.y + article.height);
    t.assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(phone, "phone", { caption: "The phone layout keeps the steps first and moves the file details below them." });
    await menu(phone, "View source");
    const dialog = phone.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "SKILL.md" }).waitFor();
    t.assert.ok(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth));
    await t.screenshot(phone, "source-phone", { fullPage: false, caption: "File selection and ZIP download fit the phone screen." });
    await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
    await phone.getByRole("link", { name: "Back to skills" }).click();
    await phone.waitForURL(web.url + "/skills");
    t.assert.deepEqual(phone.errors, []);
    await phone.close();
  } finally {
    await web?.stop();
    await gateway.stop();
    remove();
  }
}, { timeout: 240_000 });

test("team skill: edits still ask before discarding, and a disabled skill has no trial", async t => {
  const admin = await t.user("Dana"), team = await t.team(admin, "North shop"), member = await t.member(admin, team, "Ada");
  const remove = t.connector.addServices([["gmail", "Gmail"]]);
  const web = await t.stack.startWeb("team-operations", { WAKA_FLAG_PLUGIN_PREVIEW: team.id });
  try {
    await setup(t, admin, team);
    const url = web.url + "/skills/" + name;
    const page = await t.page(admin);
    await page.goto(url);
    await page.getByText("Reads", { exact: true }).waitFor({ timeout: 60_000 });
    await page.getByText("Gmail", { exact: true }).waitFor();
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).waitFor();
    await t.screenshot(page, "admin", { caption: "Dana can read the original file, edit it, download it, turn it off or delete it." });
    await page.getByRole("menuitem", { name: "Edit" }).click();
    const dialog = page.getByRole("dialog", { name: "Source files" });
    const editor = dialog.getByRole("textbox");
    const text = await editor.inputValue();
    await editor.fill(text.replace("name: weekly-stock", "name: different-folder"));
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await dialog.getByRole("alert").waitFor();
    t.assert.match(await editor.inputValue(), /name: different-folder/);
    t.assert.ok(await editor.isEditable());
    await editor.fill(text.replace("Count deliveries", "Review stock levels"));
    await t.screenshot(page, "editing", { caption: "An admin can edit a text file. The ZIP contains the published files." });
    const files = dialog.getByRole("combobox");
    await files.selectOption("regions.md");
    const discard = page.getByRole("alertdialog");
    await discard.getByRole("button", { name: "Keep editing" }).click();
    t.assert.equal(await files.inputValue(), "SKILL.md");
    await editor.press("Escape");
    await discard.getByRole("button", { name: "Discard changes" }).waitFor();
    await t.screenshot(page, "unsaved", { caption: "Closing without saving asks first. Escape returns to the same draft." });
    await page.keyboard.press("Escape");
    await discard.waitFor({ state: "hidden" });
    await t.waitFor(() => editor.evaluate(el => document.activeElement === el), { message: "focus back in the draft" });
    t.assert.match(await editor.inputValue(), /Review stock levels/);

    // Hold the actual request. Neither a later keystroke nor a file switch can race the save.
    const hold = Promise.withResolvers();
    const fileUrl = "/api/orgs/" + team.id + "/skills/" + name + "/file";
    await page.route(u => u.pathname === fileUrl, async route => {
      if (route.request().method() === "PUT") await hold.promise;
      await route.continue();
    });
    try {
      await Promise.all([
        page.waitForRequest(req => req.method() === "PUT" && new URL(req.url()).pathname === fileUrl),
        dialog.getByRole("button", { name: "Save changes" }).click(),
      ]);
      t.assert.equal(await files.isDisabled(), true);
      t.assert.equal(await editor.isEditable(), false);
      await editor.press("Escape");
      t.assert.equal(await dialog.isVisible(), true);
      t.assert.equal(await discard.count(), 0);
    } finally {
      hold.resolve();
    }
    await page.getByRole("heading", { name: "Review stock levels" }).waitFor();
    await menu(page, "Turn off");
    await page.getByText("This skill is off. Setall won't use it.").waitFor();
    t.assert.equal(await page.getByRole("link", { name: "Try in chat" }).count(), 0);
    await t.screenshot(page, "off", { caption: "The team can still read the files when the skill is off. The trial is gone." });
    const reader = await t.page(member);
    await reader.goto(url);
    await reader.getByRole("heading", { name: "Review stock levels" }).waitFor();
    t.assert.equal(await reader.getByRole("link", { name: "Try in chat" }).count(), 0);
    await reader.goto("/skills/" + name);
    await reader.getByRole("treeitem", { name: /Weekly stock/ }).first().waitFor();
    t.assert.equal(await reader.getByRole("link", { name: "Back to skills" }).count(), 0);
    t.assert.deepEqual(reader.errors, []);
    await reader.close();
    await menu(page, "Turn on");
    await page.getByRole("link", { name: "Try in chat" }).waitFor();
    await menu(page, "Delete skill");
    const confirm = page.getByRole("alertdialog");
    await confirm.getByRole("button", { name: "Delete skill" }).click();
    await page.waitForURL(web.url + "/skills");
    t.assert.deepEqual((await t.api(admin, "/api/orgs/" + team.id + "/skills")).skills, []);
    t.assert.deepEqual(page.errors, []);
    await page.close();
  } finally {
    remove();
    await web.stop();
  }
}, { timeout: 200_000 });

test("team skill: return from a file link and keep the second draft when another window saves first", async t => {
  const admin = await t.user("Dana"), team = await t.team(admin, "North shop");
  const remove = t.connector.addServices([["gmail", "Gmail"]]);
  const web = await t.stack.startWeb("source-conflict", { WAKA_FLAG_PLUGIN_PREVIEW: team.id });
  try {
    await setup(t, admin, team);
    const url = web.url + "/skills/" + name;
    const page = await t.page(admin);
    const other = await t.page(admin);
    const title = page.locator("main").getByRole("link", { name: "Weekly stock" });
    const editor = page.locator("#skill-editor");
    const discard = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
    for (const dirty of [false, true]) {
      await page.goto(url + "?file=SKILL.md");
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      const draft = (await editor.inputValue()) + " More notes.";
      if (dirty) await editor.fill(draft);
      await title.click();
      if (dirty) {
        await discard.getByRole("button", { name: "Keep editing" }).click();
        t.assert.equal(await editor.inputValue(), draft);
        t.assert.equal(page.url(), url + "?file=SKILL.md");
        await title.click();
        await discard.getByRole("button", { name: "Discard changes" }).click();
      }
      await page.getByRole("heading", { name: "Count deliveries" }).waitFor();
      t.assert.equal(page.url(), url);
      t.assert.equal(await editor.count(), 0);
    }

    await menu(page, "View source");
    await page.getByRole("dialog").getByRole("button", { name: "Edit" }).click();
    const mine = (await editor.inputValue()).replace("Count deliveries", "Review delivery costs");
    await editor.fill(mine);
    await other.goto(url);
    await menu(other, "Edit");
    const theirs = other.locator("#skill-editor");
    await theirs.fill((await theirs.inputValue()).replace("Count deliveries", "Check counts"));
    await other.getByRole("button", { name: "Save changes" }).click();
    await other.getByRole("heading", { name: "Check counts" }).waitFor();

    await page.getByRole("button", { name: "Save changes" }).click();
    const conflict = page.getByRole("alertdialog", { name: "Someone else updated this file" });
    await conflict.getByRole("button", { name: "Copy my changes" }).waitFor();
    t.assert.equal(await editor.inputValue(), mine);
    await t.screenshot(page, "conflict", { fullPage: false, caption: "Another window saved first. The second draft stays available to copy." });
    await conflict.getByRole("button", { name: "Reload file" }).click();
    await discard.getByRole("button", { name: "Discard changes" }).click();
    await t.waitFor(async () => (await editor.inputValue()).includes("Check counts"), { message: "load the published revision" });
    t.assert.doesNotMatch(await editor.inputValue(), /Review delivery costs/);
    await t.screenshot(page, "reloaded", { fullPage: false, caption: "After confirming, the editor shows the version saved in the other window." });
    await other.reload();
    await other.getByRole("heading", { name: "Check counts" }).waitFor();
    t.assert.deepEqual([...page.errors, ...other.errors], []);
    await page.close();
    await other.close();
  } finally {
    remove();
    await web.stop();
  }
}, { timeout: 200_000 });
